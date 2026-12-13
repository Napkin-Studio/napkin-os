# Napkin Studio OS: product capability inventory (state of the repo, 13 December 2026)

All sources are files in `/home/user/napkin-os` (paths below are relative to that root). Feature records (`features/<slug>.clan`) are ZIP archives; I read `shared/data.yaml` inside each. Nothing here comes from the web. No material from `client_briefs/` or `engine/rag/golden/labels/client/` was opened or copied.

**Status labels used throughout**

- **[LIVE-STAGING]** = the repo holds direct evidence it runs on the staging environment that outside testers use.
- **[BUILT]** = code is on `develop` and/or runs on UAT or a local stack, but I found no evidence it has been released to staging; often behind a flag or still in review.
- **[PLANNED]** = a design or feature record only (`exploring` / `designed`), or a doc describing intent. Not a feature.
- **There is no evidence of a production environment.** See Key Question 6.

**Two caveats that apply to every status call**

1. The checkout holds only `develop` (shallow: 50 commits, 30 Nov to 13 Dec 2026; `git branch -a` shows no `main`). Staging runs `main`. So "what is on staging today" cannot be read from git; it is inferred from Terraform config and from what feature records say.
2. The feature `status` field lags reality and cannot be used alone. Of 300 records: 177 `building`, 90 `verifying`, 15 `designed`, 11 `exploring`, 4 `shipped`, 2 `abandoned`. Example of lag: `features/agency-looks-admin.clan` is `verifying` but its `next_step` says "Released to staging in #235 (2026-11-13)". Only `brief-crew-fix`, `brief-fact-provenance`, `brief-mixed-rows` and `uat-environment` are marked `shipped`.

---

## 1. What apps and tools exist, and what goes in and comes out of each?

### Takeaway
Five tools sit in one "studio" shell per client (Brief, Research, Ideation, Production, Deck), plus a Brand Clan (brand memory) and a Style Pack. Brief Maker and Research Tool are the only two with clear evidence of running on staging with outside testers; Ideation, Deck Maker, Brand Clan and most of Production are built on develop/UAT but not confirmed on staging.

### Cited Findings

**The shell (the "OS")**
- The client dial names five tools: Brief, Research, Ideation, Production, Deck; a tool not installed shows "Soon" — `app/src/shell/nui/Dial.tsx` (lines 6, 24-26, 93-99).
- The public app manifest lists only two apps, Brief Maker 0.2.0 and Research Tool 0.1.0 — `app/public/apps.json`. The build script packs six templates (brief-maker, campaign-research, deck-maker, ideation, production, brand-clan) — `app/package.json` (`apps` script).
- Production and Deck Maker still have "coming soon" teaser cards that disappear once the app is installed — `app/src/shell/comingSoon.ts`.
- New shell (one OS bar, client desk with dial, client page, agency theme, Decisions drawer) is `verifying` — `features/new-ui-shell.clan`. OS frame with Portals (Made from / Made into / Link), one Share menu, status line: `verifying`, PR in review — `features/os-bar-portals.clan`; merged commits `f0b83e7` (#412) and `92adbd2` (#466) in `git log`.
- Spin-off in any direction and linking existing documents with versions and "Update" notices: `verifying` — `features/spinoff-and-links.clan`; contract `docs/contracts/os-layer.md` §5.
- Delete and a 30-day restorable Trash per client for every tool: `verifying` — `features/library-trash.clan`, `docs/contracts/production-clan-app.md` §8a.
- Guided tours (welcome, quick tours, "Become a pro"): merged (#457, #467) but "flag tours stays off" — `features/guided-tours.clan`. **[BUILT, flagged off]**

**Brief Maker — [LIVE-STAGING]**
- In: a typed prompt and/or attachments (host-extracted text; images png/jpeg/gif/webp up to 5 MB; a file with neither is "recorded unread and grounds nothing") — `docs/contracts/middleware-api.md` §10.1. Can also start as a spin-off from a Research document, carrying its facts and findings — `app/templates/brief-maker/context.md`.
- Out: a structured creative brief: project, client, background, objectives (commercial/behavioural/attitudinal), audience, competitor context, insight, single-minded proposition, reasons to believe, desired response (think/feel/do), tone and world, budget and scope, mandatories, open questions — `app/templates/brief-maker/context.md`; the server schema adds job, barrier and objection — `docs/contracts/middleware-api.md` §10.2.
- Export: "Download PDF" and a "Client copy PDF" (offered after lock) — `app/templates/brief-maker/index.html` (lines 5899, 5906). A4 PDFs in the apps' fonts and offline rendering merged (#453, #466) — `features/pdf-a4-fonts.clan`, `features/pdf-renders-offline.clan` (both `building`). Footnoted Sources list with links in the export: `verifying` — `features/brief-sources-in-export.clan`.
- A person locks the brief with an `approve`; a client's answer to a locked document is recorded by agency staff as a `client_review` — `docs/contracts/os-layer.md` §7, §7.5.
- Evidence it is on staging: a staging job dated 2026-10-19 is analysed in `features/brief-fact-provenance.clan`; staging Terraform sets `NAPKIN_BRIEF_JUDGE = "review"` and `NAPKIN_BRIEF_RESEARCH_MAX = "6"` — `infra/envs/staging/main.tf`.

**Research Tool (campaign-research) — [LIVE-STAGING]**
- In: a prompt plus any number of files; one action, "Start research" — `app/templates/campaign-research/README.md`.
- Process: one grounded extraction fills "the ask" (nineteen fields) with each field marked extracted / proposed / confirmed / stated; "Abstain, never guess"; research runs per lens × market (eight lenses) in parallel; disagreements stay open as contests; a synthesis is a "finding" labelled *derived by the agent* until a human verifies it; budget is a band, never the figure — `app/templates/campaign-research/context.md`.
- Out: a report laid out by an agent over the record, pinned facts with source records and quotes, findings, gaps, an evidence map, questions a person can ask of a fact; a person can verify, reject or correct and the document is re-reconciled — `docs/research-tool-experiment/README.md`, `features/review-in-document.clan`, `features/research-new-ui.clan`.
- Export: "Download PDF" — `app/templates/campaign-research/index.html`.
- Staging wiring: web search through Tavily (Nova grounding as fallback), the jev checker, Claude on Bedrock, knowledge layers in Postgres — `infra/envs/staging/main.tf` (`middleware_env`, `middleware_secrets`).

**Ideation — [BUILT]** (see Key Question 3)

**Deck Maker — [BUILT, UAT only]** (see Key Question 4)

**Production Tool — [BUILT; hosted on its own hackathon stack and UAT; staging not confirmed]** (see Key Question 4)

**Brand Clan (brand memory) — [BUILT]**
- One document per "look" of a client's brand (e.g. Original, Zero, Summer 26): logos, colours, typography, voice, imagery style and bans, source file; versioned; work holds a frozen copy and changes only when a person presses Update; "Never invent a colour, a font or a rule" — `app/templates/brand-clan/context.md`, `docs/contracts/brand-clan.md`.
- Built from an uploaded brand-book PDF by a background job (capped at 120 pages; vector logos cut from the PDF) — `features/brand-clan.clan` (`design.approaches`, `build_log`).
- Readers built: a Brand Clan chip in Brief Maker and Research, the deck wears the client's look and logo, a Production node, end card logo/colour — `features/brand-clan.clan` build_log, 24-30 Nov.
- Status `building`; newest commits are 13 Dec 2026 (#470, #471 in `git log`; `features/brand-build-host-save.clan`). The record says it "reaches UAT only after the 4-tool gate".

**Style Pack — [BUILT, partial]**
- Decides how pitch pictures look (look words, palette, this-not-that, banned imagery, reference images with rights); only `own`/`licensed` references are sent to an image model; carries no words that reach a slide — `app/templates/style-pack/context.md`; `features/deck-look-kits.clan` is `building`.

### Inferences
- A salesperson can truthfully demo Brief and Research as the working core, and show Ideation, Deck and Production as the direction, but should not present the five-tool chain as generally available.
- The on-ramp for an agency is "prompt + the client's files in, structured brief or research report out as PDF".

### Gaps
- Whether Ideation, Deck Maker, Brand Clan and the newer Production features had reached staging by 13 Dec cannot be confirmed (no `main` in the checkout).
- I did not run any app, so UI claims rest on contracts, templates and feature records, not observation.

---

## 2. What does the briefing engine do?

### Takeaway
Two different brief pipelines exist, and the pitch must not mix them up. The README's "Loops 1–7 / BetterBriefs scorecard / RAG over award corpora / golden-brief fill" describes the standalone `engine/` (desktop and CLI path). The hosted Brief Maker runs the middleware's own planned flow (capture, plan, whole-brief draft, review), and as of the repo it gets **no award-corpus precedent at all**, because no retrieval service is deployed.

### Cited Findings

**The standalone engine (`engine/`) — [BUILT; CLI and desktop/local path, not the hosted path]**
- Loop 1 parse/ingest with a "no-loss ledger" and no RAG (hard invariant); Loop 2 first-round brief plus open questions; BetterBriefs 7-dimension scorecard; Loops 3–7 (research, insight, proposition, substantiation, QA) grounded in "four award corpora (IPA · Cannes Lions · D&AD · Effie) + 130 planning playbooks, every claim cited"; Golden Brief fill via "a judged candidate tournament"; "Never overwrites a client-stated fact; failures become open questions, not inventions" — `engine/README.md`.
- Reads .txt/.md/.docx/.pdf/.eml and images (vision); emits md/docx/pdf — `engine/README.md` (code map, Run).
- Every model call is Claude by default; with no route to Claude the run stops rather than write with another model — `engine/README.md` (ADR 0006 reference).
- The corpus is licensed and not in the repo; vectors live in a remote Qdrant; the public repo ships paraphrased "digests" — `engine/DEMO.md`, `engine/README.md` ("Data hygiene").
- The corpus size is given as 7,315 chunks/points (IPA, Cannes, D&AD, Effie, playbooks, templates) — `foundation-spec.clan` (`layers` L4), `features/award-data-fit.clan`.

**The hosted Brief Maker (middleware) — [LIVE-STAGING]**
- "Brief Maker moves off `engine/agent-server/` … onto the middleware"; stages extract, draft, judge — `docs/contracts/middleware-api.md` §10, §10.2.
- Drafting through the external brief engine was **removed on 2026-12-04**: "The middleware's own planned job … is the only drafter" — `docs/contracts/middleware-api.md` §10.14.
- The crew: "Ellis captures what the input says, Sam plans, Dara writes the whole brief in one call, Jude reviews it" — `features/brief-intake-qa.clan` (problem).
- "Capture never reads research": captured fields come from the client's own material only — `app/templates/brief-maker/context.md`.
- **No precedent reaches hosted briefs:** "NAPKIN_RETRIEVAL_URL is set nowhere in infra/, so the deployed Brief Maker gets no passages at all"; restated 10 Nov: "a deployed Brief Maker still gets no precedent of any kind because no retrieval service is deployed" — `features/award-in-brief-maker.clan`. I confirmed no `RETRIEVAL_URL` in any `infra/**/*.tf`. "No AWS service reads a RAG store yet" — `features/award-data-fit.clan`.
- A scorecard exists in the hosted flow's code and template (`server/napkin/brief/checkloop.py`, `planned.py`, `capture.py`, `app/templates/brief-maker/schema.json` mention it); I did not verify how it is shown.

**Fact provenance — [marked `shipped` in its record; prompted by a staging job of 2026-10-19]**
- Every claim traces to its facts; a value worked out from several facts records `{kind: derived, cites, working, check: recomputed}` and Sources shows a "Worked out from 2 facts" row — `features/brief-fact-provenance.clan`.
- Redraft provenance (records the person's ask, credits the drafting agent, "drafted by Dara · you accepted") is `verifying` — `features/redraft-provenance.clan`.

**Hard checks — [BUILT; `verifying` / `building`]**
- Insight checked against four tests and proposition against five from the agency planning skill, "single minded as a hard check"; an "and" joining two thoughts fails and goes back to the drafter — `features/brief-hard-check.clan`. Caveat in the record: "The real judge's accuracy on the labelled set is unmeasured".
- First-draft checks (word limits, one-sentence proposition, assumptions marked "To confirm:") — `features/brief-first-draft-checks.clan` (`building`); it notes three parts "still run over their limit after one rewrite".

**Proposition candidates — tested and dropped**
- The candidate-and-rank step for propositions failed its pre-registered test on 10 Nov 2026 ("W 4, L 6, net -2"); only a wording port shipped. The tournament code runs only under `NAPKIN_BRIEF_FLOW=fields`, which no environment sets — `features/brief-proposition-candidates.clan`.

**Award library — off**
- Award case library (5,493 cases plus 1,595 IPA entries): "Library is OFF everywhere"; A/B "concluded 10 Nov: stop at reachable but dark" — `features/award-data-fit.clan`, `features/award-in-brief-maker.clan`.

**Intake questions — [BUILT, not default]**
- Up to 3 skippable questions before drafting, optional (`intake` flag) — `features/brief-intake-qa.clan` (`building`), `docs/contracts/middleware-api.md` §10.1.

**Research agent**
- In the hosted product research is the Research Tool (above); a brief "may cite pins and findings" carried from it, and an unverified finding caps certainty at medium — `app/templates/brief-maker/context.md`.

### Inferences
- Claims that are safe today for the hosted product: no-loss capture of the client's words, per-claim sourcing, assumptions visibly marked "To confirm", a reviewing agent, sourced PDF export.
- Claims that are **not** safe for the hosted product today: "grounded in Cannes/IPA/D&AD/Effie award cases" and "golden-brief tournament". Those are true of the engine on a developer or desktop setup with corpus access, not of staging.

### Gaps
- No committed quality benchmark for hosted briefs: the regression guard is only `exploring` — `features/brief-eval-guard.clan` ("Nothing in scripts/check.sh fails when a change makes briefs worse").
- I could not determine whether the BetterBriefs scorecard is visible to users in the hosted Brief Maker.

---

## 3. What does the Ideation / territories tool do?

### Takeaway
Territories (AI crew writes the routes) was built in November, then **removed on 6 December 2026** and replaced by Ideation: a board for the room's own ideas that agents extend, theme and build into campaigns for a greenlight. Ideation is merged to develop and marked `verifying`; a staging release is not evidenced.

### Cited Findings
- Territories "was removed on 2026-12-06 … its documents went to Trash"; its contract is kept only for the route shape — `docs/contracts/ideation.md` (header); `features/territories-removal.clan`; commit `b33dbc0` (#421).
- Why the change: "Territories is AI-first … Agencies ideate as a room" — `features/ideation-board.clan` (problem).
- Flow, three steps: Board (insights from a linked brief/research; ideas typed with who said them and a kind: idea, question, line, reference, execution; agents add starters and push on request; themes), Campaigns (one route per theme, then worlds, checks and a blind judge), Greenlight (the hand-off; no document lock) — `docs/contracts/ideation.md` §2, `app/templates/ideation/context.md`.
- Limits in the schema: up to 150 ideas, 12 themes, 12 people — `docs/contracts/ideation.md` §3.1.
- Attribution: every card, move and rename by a person is that person's decision; every agent card is one attributed decision; "an agent never writes a path a person set; it records a proposal" — `features/ideation-board.clan` (done_when).
- Starts blank or from a Brief/Research document; a brief can be linked later — `app/templates/ideation/context.md`.
- "A room, one person typing on one shared screen. No multi-user sync." — `docs/ideation/BUILD-PLAN.md` §2.
- Export: "Download PDF" — `app/templates/ideation/index.html`. Hand-off targets are Deck and Production — `docs/contracts/production-clan-app.md` §6.
- Pictures on greenlit campaigns (Runway frames): merged (#424, #426) but switched on for UAT only (`territory_images`, cap USD 2.00 per document) — `infra/envs/uat/variables.tf`, `features/ideation-pictures.clan`. **[BUILT, UAT only]**
- Model choice per client: idea steps use Fable 5.2 only where the client record allows it, otherwise Opus 5.5; on Bedrock, Fable needs `aws_review` retention, which "keeps a consenting client's Ideation prompts and answers for up to 30 days for AWS review" — `features/ideation-fable-consent.clan`.
- Staging status: the same record (6 Dec) speaks of "the release that brings Ideation to staging" as still to come. Voice input is deferred ("skip voice for now") — `features/ideation-board.clan` (open_questions).
- The research note behind the tool admits its limits: "None of the three designs proves its output beats one good prompt"; the Safe/Stretch/Brave ladder is "Napkin's own" device, not sourced — `docs/territory-research-2026-11-02.md`.

### Inferences
- The pitch line is "your room's ideas, captured with who said what, extended and organised by agents, turned into campaign routes you greenlight", not "AI generates territories for you". That positioning change was deliberate.

### Gaps
- No blind comparison against a plain prompt is recorded for Ideation.
- No UAT walk-through result for Ideation is recorded ("UAT walk … not now").

---

## 4. What do the Deck Maker and the Production Tool do?

### Takeaway
Deck Maker builds a sourced pitch deck (PPTX, PDF, web) from a prompt, documents, a brief, research and greenlit routes; it runs in the cloud on UAT only. The Production Tool takes a sketch and a short script through characters, storyboard frames and video clips to a rendered ad on Runway models; picture and video work is extensive, **sound is designed but not built**.

### Cited Findings

**Deck Maker — [BUILT, UAT only]**
- In: any mix of a prompt, attached documents, the Research document and the brief; "At least a prompt, a document, a brief or research is needed" — `engine/deck/README.md`.
- Out: "`deck.json` → web deck, `.pptx`, PDF and a HyperFrames slideshow, with every number traced to its source" — `engine/deck/README.md`. The app exports pptx, pdf, json, html — `app/templates/deck-maker/index.html` (`exportDoc`).
- Five deck types (agency pitch, tender response, investor seed, credentials, creative work) and slide size 16:9, 4:3 or A4 — `app/templates/deck-maker/context.md`.
- Rules: every number traces to research, brief or prompt; unsourced claims are labelled opinion/proposal; unknowns stay labelled placeholders such as `[Agency]`; the engine never searches the web — `app/templates/deck-maker/context.md`, `engine/deck/README.md`.
- Length: aims at 10 presented slides, never more than 15, with a "reserve" of held-back slides — `docs/deck-maker/overhaul-2026-12.md` §1. Known gap there: "the Review screen has no control for adding a reserve slide".
- Human gates (storyline, territory, idea) stop the run until approved — `app/templates/deck-maker/context.md`; `features/deck-simple-plan.clan` reduces this to one sign-off when a brief and greenlit route are attached (`building`).
- Cloud: the deck engine container is enabled in UAT's Terraform (`deck_enabled`, default true in `infra/envs/uat/variables.tf`) and is **not set in staging's** (`infra/envs/staging/main.tf`; module default `false` in `infra/modules/services/variables.tf`). "Staging switch-on after UAT has run a few decks" is an open question — `features/deck-cloud.clan`.
- Pictures on slides via Runway: "enabled on UAT only", capped at USD 2.00 per deck — `infra/README.md`.
- PowerPoint caveats: in the cloud render mode "the report says the PowerPoint was not visually checked" — `engine/README.md` (`NAPKIN_DECK_RENDER`); "The pptx names Newsreader but embeds no font" — `features/deck-simple-plan.clan`.
- All 29 `deck-*` records are `building` except `deck-frames-in` (`verifying`) — feature status table from `features/*.clan`.

**Production Tool — picture and film**
- Three stages, Canvas → Storyboard → Video: draw or drop characters, generate and name them (`@maya_front`), write a script (up to 600 characters; 10/15/20 s; 9:16, 1:1, 16:9), plan 2–8 shots, draw frames, make one clip per shot, leave timed notes, pick takes, "Render ad", download — `site/production-tool/index.html`, `docs/production-tool/guide.md`.
- Models: "Runway runs every step": frames on Gemini 3 Pro / 3.1 Flash, clips on Veo 3.1 / Fast, clip edits on Aleph 2 — `site/production-tool/index.html`.
- Every render "ends on the 2.5 s 'Made with Napkin Studio' card" — `site/production-tool/index.html`; `features/ad-end-card.clan` (`building`). The end card can take the client's logo and colour from a Brand Clan — `features/brand-clan.clan` build_log (A55).
- Export: "a zip with your project (.clan, with its full history) and all its pictures and clips" — `site/production-tool/index.html`.
- History "lists the changes to your project, and who made each one: you, Dex or a model" — `site/production-tool/index.html`.
- Hosting: it ran on its own "hackathon" AWS stack for an event on 2026-10-07 — `napkin-studio.clan` (handoff H-1), `infra/envs/hackathon/`. UAT is set up to serve it at `/production` — `features/uat-production-tool.clan` (`building`). On staging the relay settings are "Empty until a person sets them" — `infra/envs/staging/main.tf` (comment above `production_relay_url`).
- Production as a normal library app (documents saved in the OS library, 32 MiB save limit, conflict detection, snapshots) — `docs/contracts/production-clan-app.md`; umbrella record `features/production-as-clan-app.clan` is `designed`, children `building`.
- Built on develop, status `building` unless noted: image editor with box/brush, masks and layers (`image-editor`, `image-editor-masks-layers` verifying); Art Director, "ad artwork made in place, adapted to every size, checked against the brand" (`art-director`, #414 merged); delayering a picture into layers (`delayering`, behind `flags.layers`); one concept in every format: billboards, TV, reels, print (`campaign-formats`, 67 draft formats); connected video (`connected-video`, behind `flags.connectedVideo`); Draft/Standard/Final clip quality (`clip-quality`); character cards (`character-cards`); notes that patch one moment of a clip (`clip-moment-edit`, verifying); script editor (`script-editor`, verifying); Pro mode "Producer makes the film up to clips" (`pt-producer`, `flags.producer` per agency); video and audio files as canvas inputs (`pt-media-inputs`); Claude sees and plans every step (`claude-layer`) — all `features/<slug>.clan`.

**Production Tool — sound: [PLANNED]**
- "The Production Tool cannot make sound" — `features/audio-elevenlabs.clan` (problem). Stitch "renders picture only" (`-an`) — `features/audio-music.clan` (problem).
- All sound records are `designed`, none built: `audio-contracts`, `audio-director`, `audio-elevenlabs`, `audio-mix`, `audio-music`, `audio-native`, `audio-ui`, `lipsync`, `radio-bridge` — `features/*.clan`. The plan is `docs/production-tool/audio-and-models-plan.md` ("It is a proposal").
- ElevenLabs direct integration is still an open owner decision — `napkin-studio.clan` (`open_decisions`).

### Inferences
- Deck Maker's sellable point is traceability (every figure sourced, placeholders never invented), not design polish; the records still show active work on "decks that look designed" (`features/deck-type-flows.clan`).
- Production can credibly be shown for storyboards, key visuals, size adaptations and silent animatics. A finished ad with voiceover and music is not something the tool produces today, by the audio records' own account.
- The mandatory "Made with Napkin Studio" end card would matter to an agency delivering client work; I found no setting that removes it.

### Gaps
- `docs/production-tool/guide.md` and the site page predate much of the later work (e.g. the guide still marks Napkin Studio sign-in "Planned"), so the true current UI may differ.
- No evidence of any ad made for a paying client inside the tool; `features/pt-producer.clan` says the owner made a 30 s client ad "outside the tool … by hand".

---

## 5. What are the genuine differentiators?

### Takeaway
The defensible differentiators are structural: an open file format that records who or what wrote every field and why, human-held fields agents cannot overwrite, per-claim sourcing, and a per-agency isolation design. Several are only partly live, and the repo contains **no mention of the EU AI Act**.

### Cited Findings

**CLAN provenance and decision ledger**
- A `.clan` is a standard ZIP holding data, the decision chain, the output schema and a rendered human view; "a mutation without `--agent` and `--action` is rejected the same way a JSON parser rejects malformed syntax"; human edits land as `edited_by: human` — `README.md`.
- Format, CLI and SDK are open (MPL-2.0); "There's no CLAN runtime, no CLAN cloud" — `README.md`, `LICENSE`.
- Published benchmark (run 2026-06-12): 0 unattributed entries; contested parallel writes all surfaced with both sides; 186/186 tests, 26/26 conformance — `README.md` (scorecard).
- Honest limit: "Provenance is only as truthful as the agents. In one of five heavy reps, an agent wrote attributed decisions for edits it never made" — `README.md` ("Where CLAN loses").
- `clan export doc.clan --provenance` appends the attributed decision log to an export — `app/templates/EXPORT-CONTRACT.md`.
- In the product: a Decisions drawer (`features/new-ui-shell.clan`, verifying); a plain-words Decisions story is merged "behind a flag" (#460) — `features/decisions-panel-plain.clan`.
- Human-held fields: a part a person wrote last "is proposed, not written" by agents — `docs/contracts/middleware-api.md` §10.1; same rule in Ideation and Research contexts.

**Confidentiality model — [PARTIAL]**
- Rule since 2026-11-13: Confidential material "is shown in full to the agency and to the client"; Napkin never ingests it into layers, RAG, harvest, evals, goldens or training — `docs/contracts/os-layer.md` §4 "Confidential (C4)"; `features/confidential-means-napkin-never-sees.clan`.
- That record is `building`; on 29 Nov its commits were local "not pushed". Open items it lists for the owner: run-log bodies on staging/UAT keep client material "with no expiry but the purge"; the dogfood record keeps every request body; CloudWatch keeps detail text 30 days; a mark "stops future writes only" (no retraction); the brand layer still receives unmarked client facts.
- Confidential "is never a model gate": marked parts may still be sent to the model — `docs/contracts/os-layer.md` §4.
- Brand-to-brand boundary enforced by retrieval scope; brand knowledge is shared "Never — not even between brands inside one agency" — `foundation-spec.clan` (decision C1; layer L2).

**Tenancy and data location**
- Design: a Postgres database per agency, a separate vector store per agency with its own KMS key ("deleting it makes every copy of its vectors unreadable"), a shared read-only house corpus; region default `eu-west-1` — `infra/README.md`, `infra/envs/staging/variables.tf`.
- Each agency is its own workspace with its own clients, library and Trash — `docs/contracts/os-layer.md` §12, `docs/contracts/production-clan-app.md` §8a.
- Reality on staging: "Until the middleware takes its scope from the signed-in person's agency, it works as our own test tenant" (`NAPKIN_DEV_ORG = "org/sandbox"`) — `infra/envs/staging/main.tf`.
- Model routing: Claude on Amazon Bedrock, but most models go through `global.` cross-region inference profiles (only Opus 4.6 uses an `eu.` profile) — `server/napkin/model_routes.py` (ALIASES).
- Third parties: Runway (which runs Google image/video models), Tavily search, jev (TypeSafe) — `site/production-tool/index.html`, `infra/envs/staging/main.tf`. Processing regions for Runway/Google are "not yet confirmed" — `features/tenant-limits.clan` (open_questions).

**Agency branding ("looks") — [LIVE-STAGING]**
- People page with People | Agencies tabs: per-agency base and accent colours, an SVG wordmark, draft → publish, shown on the OS bar, sign-in card and brief header — `features/agency-looks-admin.clan` ("Released to staging in #235 (2026-11-13)"), `features/agency-style.clan`.
- Limit: only the Napkin admin (`engineer@napkin`) can edit looks; "Agencies editing their own look" is a non-goal — same record.

**Sign-in, roster, people**
- Staging: sign in as `name@agency` with **no password**; "Anyone who knows a roster name can sign in as that person; sign-ins are logged with their IP" — `infra/envs/staging/main.tf` (comment), `features/no-password-sign-in.clan`.
- UAT: password sign-in via Cognito with the People list as the gate — `infra/README.md`, `features/uat-password-sign-in.clan` (#419).
- Welcome emails, first-login password, Forgot password, disable, sign-out-everywhere: merged (#455) for UAT; needs SES production access and DNS records — `features/welcome-invites.clan`. Invite-only; MFA is a stated non-goal.

**Spend control**
- Per-agency monthly AI spend ledger and admin-set caps for Brief/Research/Ideation/Deck: merged (#459), UAT, "Ships off: no caps set means no refusals" — `features/spend-caps.clan`. "Billing, invoices or charging agencies" is a non-goal.
- Production has its own per-agency monthly cap, daily quotas and a model-maker allowlist — `features/tenant-limits.clan` (`verifying`).

**Other**
- Picture rights are tracked (own / licensed / client-supplied / reference-only) and only own or licensed references go to an image model — `app/templates/style-pack/context.md`.
- Licence gate: every dependency, font and model weight must satisfy `licences/policy.toml` — `CLAUDE.md`, `features/licence-gate.clan`.
- Desktop app: Tauri builds for macOS/Windows/Linux exist (releases v1.0–v1.1.5 as "CLAN Viewer") — `CHANGELOG.md`, `README.md`. The architecture decision demotes it: "the desktop app is demoted to an offline presenter"; "browser first" — `foundation-spec.clan` (answers; decision P1). macOS bundles "are not signed or notarized" — `README.md`.
- Hosted address: `https://studio.napkin.ie` appears as the example studio URL in `crates/napkin-web/src/invites.rs`; staging's real URL is a Terraform output, HTTP on the load balancer's name unless a certificate is set — `infra/envs/staging/variables.tf`.

### Inferences
- **EU AI Act relevance is my inference, not a repo claim.** The ingredients that would support a transparency story exist (field-level human-vs-agent attribution, "derived by the agent" labels, sourced claims, exportable decision log, model and subprocessor records). Nobody in the repo has mapped them to the Act, and nothing labels generated images or video as AI-made for the audience.
- "Portable, open file you can take with you" is a real anti-lock-in point: Production exports the `.clan` with full history and all media.
- "EU-hosted" needs care: storage is in `eu-west-1`, but `global.` inference profiles and Runway mean prompts and pictures may be processed outside the EU.

### Gaps
- No DPA, subprocessor list approved by counsel, security certification or retention policy is in the repo; `tenant-limits` says the notice awaits "the owner and counsel".
- No statement of whether model providers train on inputs.

---

## 6. What limitations, open questions and gaps would a buyer hit?

### Takeaway
This is a pre-commercial product in tester/dogfood mode: one staging environment used by a handful of outside testers, no production stack in the repo, passwordless sign-in on staging, and no real-time collaboration.

### Cited Findings
- **No production stack:** `infra/envs/` holds only `hackathon`, `staging`, `uat`. `CLAUDE.md` and `.github/workflows/deploy.yml` describe a manual production deploy, but no `envs/production` exists anywhere in the repo.
- **Who uses it today:** staging's roster has 13 accounts: 5 Napkin, and "Outside testers (owner, 2026-10-20)" at three agency ids (`boysandgirls` ×3, `core`, `six`) plus three individuals — `infra/scripts/accounts.napkin.tsv` (agency ids only read; confirm permission before naming any of them in a pitch).
- **Staging is a dogfood build:** "everything consenting accounts do is recorded, bodies included" — `infra/envs/staging/main.tf` (`web_dogfood = true`); model-call bodies logged too (`middleware_runlog_bodies = true`).
- **Security posture on staging:** no passwords (above); UAT "is plain HTTP until it has a certificate" — `infra/README.md`.
- **No multi-user editing:** "One editor at a time, with presence" — `foundation-spec.clan` (decision N1); Ideation is "one person typing on one shared screen" — `docs/ideation/BUILD-PLAN.md`. Live collaboration appears only in a `designed` record — `features/canvas-engine.clan`.
- **Admin is Napkin's, not the agency's:** one People admin (`engineer@napkin`) adds people and sets looks — `features/people-admin.clan`.
- **No retrieval/precedent in hosted briefs** and award library off (Key Question 2).
- **Learning loop not closed:** "Until accepted-harvest ships, verified findings and corrections reach the layers by no route" — `features/review-in-document.clan`.
- **Tenant operations missing:** usage, audit, deletion by tenant, alarms and provider status are only `exploring` — `features/tenant-ops.clan`. "No alarm anywhere in infra/" — `features/tenant-limits.clan`.
- **Production Tool:** no sound (Key Question 4); provider safety refusals are never retried and may still be billed; "Stop waiting … may still be charged" — `site/production-tool/index.html` (FAQ). Stitched ad is "at most 1280 px" — `features/clip-quality.clan` (open_questions).
- **Single points of failure:** "One RAG host is one failure domain" — `infra/README.md`.
- **Engineering process facts a technical buyer may ask about:** agents write most of the code under an approved-design workflow — `CLAUDE.md`. `napkin-studio.clan` still lists "main CI is red" under `plan.now` and "Pick the 5-7 metrics the project is judged on" as undecided; that file's doc index was last verified in October, so it may be stale.
- **Old vision doc vs today:** `napkin-studio-os.clan` (version "0.1 — concept", last verified 2026-06-24) describes NVIDIA NIM, a "Creative Tool" and immersive brief templates. Treat it as history; it also flags "On-premise NIM deployment" as an enterprise blocker, which the current Bedrock design does not address.

### Inferences
- A buyer asking for SSO, MFA, an audit export, a DPA, an SLA, or self-service user management would find none of them today.
- The honest framing is a design-partner pilot, not a product purchase.

### Gaps
- No uptime, incident or support information exists in the repo.
- I could not confirm how many testers are active or what they have produced.

---

## 7. Is there pricing, a seat model, cost-per-brief or time-saving data?

### Takeaway
There is **no pricing, seat model or commercial terms anywhere in the repo**, and no measurement of time saved against a human process. There are solid internal figures for what each run costs Napkin in model spend and how long the machine takes.

### Cited Findings
- No pricing: searches for seat, subscription, pricing, pilot and € turned up only fictional demo content (`design/new-ui/*.html`, `app/public/mock-clan/`). "Billing, invoices or charging agencies" is a non-goal — `features/spend-caps.clan`.
- Product intent: "A product sold to agencies" — `foundation-spec.clan` (answers).
- Brief, desktop path on the user's own Claude account: "roughly $0.30–0.40 and ~90 seconds each; regenerating a single field is about $0.13 and ~10 seconds" — `README.md`.
- Brief, engine: "Measured on 3 real briefs, 2026-09-23: 110–157 s and $0.35–0.44 per brief (was 294–351 s, $0.46–0.64)" — `engine/README.md`.
- Brief, hosted flow: "median estimated cost 0.59 USD a job (0.50 to 0.93)"; review call median 43 s — `features/brief-proposition-candidates.clan`.
- Deck: "about $0.50-0.95 a deck" — `engine/deck/README.md`; "a deck costs about 0.50 to 1.25 USD" — `infra/modules/services/variables.tf`; default cap USD 2.00 per run — `engine/README.md` (`NAPKIN_DECK_MAX_USD`).
- Production per job (Runway list, checked 2026-10-08): character/view/frame/box edit $0.20, clip $1.20 (Fast $0.60), clip edit $1.40; daily limits "usually 40 picture jobs, 6 clips and 3 renders" — `site/production-tool/index.html`.
- Production per ad: "a typical 15 s ad costs $8.40 and a heavy ad with 3x retakes $25.20. Priced at the plan's real Veo cost, they are about $20.40 and $61" — `features/tenant-limits.clan` (problem, item 8).
- Infrastructure: "Total, 3 agencies ~115–130" USD/month for the data plane; each extra agency about $2 — `infra/README.md`.
- Model list prices are in one table — `engine/prices.json`.
- Time target, unproven: a first draft "in about 3 minutes" is the aim; the record requires a live three-run table "before any 3-minute claim" — `features/brief-intake-qa.clan`.
- CLAN format benchmark: "Wall-time savings are modest. ~12–18% on 8–10 hop chains" — `README.md`. This is about agent pipelines, not agency hours.
- Measured quality experiments (all null or negative): sharpen pass "no quality gain (234 vs 236, noise)" — `engine/README.md`; proposition candidates dropped; award library no drafting effect — records cited in Key Question 2. One positive: award library preferred "27 to 2" in thin categories on the engine path — `features/award-in-brief-maker.clan`.
- An internal expert test scored a Brief Maker output "6.5/10" — `features/brief-hard-check.clan` (problem).

### Inferences
- Variable AI cost per brief or deck is well under one US dollar, and tens of dollars for a generated ad. Any price would be set by value and support cost, not model spend.
- Speed claims should be phrased as machine time ("a first draft in a couple of minutes"), since nothing measures end-to-end planner hours saved.

### Gaps
- No pricing, packaging, contract terms, pilot terms or customer results to cite. All would have to come from the owner.
- No case study or testimonial is in the repo.

---

## 8. What is in `site/`, and how does the product describe itself publicly?

### Takeaway
`site/` holds exactly one page, an intro to the Production Tool. There is no marketing site for Napkin Studio OS as a whole in the repo; the nearest thing to public positioning is the top of `README.md`.

### Cited Findings
- `site/` contains only `site/production-tool/` (a static page, published by GitHub Pages on pushes to develop) — `site/production-tool/README.md`.
- Headline: "From a drawing and a script to a finished ad." Sub-line: "Draw or drop your characters, write a few lines of script, and a small crew plans the shots, draws the frames and makes the clips. You stay in charge of every version." — `site/production-tool/index.html`.
- Sections: "Three stages: Canvas, Storyboard, Video"; "Three agents, each with one job" (Dex directs, Ellis reads your notes back, Jude checks); "Runway runs every step"; "Nothing you do is final" (every version kept, undo any time); FAQ with per-job costs — `site/production-tool/index.html`.
- Stated on the page: screenshots "are from a test run with placeholder pictures (marked MOCK)"; the Home page shown "isn't in the tool yet"; "There is no 'Try it' link on purpose: people open the tool from Napkin Studio" — `site/production-tool/index.html`, `site/production-tool/README.md`.
- Repo-level positioning: "a provenance-native application platform built on the CLAN format"; "CLAN is the open file format; Napkin Studio OS is the platform on top of it. *Powered by CLAN.*" — `README.md`.
- Brand rule for exports: say "Napkin" once; footer "powered by CLAN" — `app/templates/EXPORT-CONTRACT.md`.
- Earlier tagline: "A provenance-native creative OS for ad agencies, built on CLAN" — `napkin-studio-os.clan` (concept doc, June 2026).

### Inferences
- Public copy is developer- and maker-facing. There is no agency-buyer messaging (no benefits, proof, pricing or call to action) to reuse; the pitch has to be written fresh.
- The crew-of-named-agents device (Ellis, Sam, Dara, Jude in Brief; Dex, Ellis, Jude in Production) is a consistent, demo-friendly way to explain who did what.

### Gaps
- No brand guidelines for Napkin's own sales material, no customer logos cleared for use, no screenshots of the current Brief/Research UI in `site/`.
