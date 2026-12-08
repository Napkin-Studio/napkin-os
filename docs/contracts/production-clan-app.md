# Production as a CLAN app: the contract

Normative for features `production-as-clan-app` (stages 0 to 3). Source: BUILD-PLAN section 2. Vectors: `docs/contracts/examples/production-clan-app/*.json` (regenerate with `make_vectors.py`; the host tests and `production-tool/web/src/test/hostStub.ts` both read them). A change here is a recorded decision first.

Notation: `{t}` the tenant id (`GET /api/session` `tenant`); `{doc}` the library document id (the string in `/t/{t}/d/{doc}`); `V` a version, `sha256:<64 hex>`, the sha256 of the archive bytes. Every route is under `/api` and needs the session cookie (none: 401). Another tenant's document: 404.

## 1. Save: `PUT /api/t/{t}/d/{doc}/save`

- Request: `Content-Type: application/vnd.clan+zip`; `If-Match: "V"` (required); `X-Clan-Reason: interval|accept|manual|handoff|export|landing|conflict` (default `interval`; `conflict` is "Save this as a new version" after a 409, added 2026-12-08 with features/person-handoff.clan); body the `.clan` bytes, at most 32 MiB.
- 200: `{"version":"V2","saved_at":"<RFC 3339>","snapshot":true|false}` and `ETag: "V2"`. `V2` is the sha256 of the bytes sent.
- 409: `{"error":{"code":"conflict","message":"This project was saved from somewhere else since you opened it."},"latest":"V3"}`; the store is untouched. Since 2026-12-08 the body also carries `"by":{"id","name"}|null` and `"saved_at":"<RFC 3339>"|null`, who made the stored version and when (the last whole-document save, else the newest person's decision in its chain that is not a `lease`), so the conflict box can name them. Additive: a reader that ignores them is unchanged.
- 428 no `If-Match`. 422 the document is not an instance of `ie.napkin.production` (another app, or a template), or the archive's document identity is not this document's. 400 unreadable archive. 413 over 32 MiB. 404 missing or another tenant's. 401 no session.
- Document identity is `manifest.document_id`, falling back to `manifest.id` for older files. `manifest.id` is per revision and is never compared. (Clarified 2026-11-23 with the lead.)
- The manifest's `client` and `title` in the saved bytes are taken as sent.
- Error bodies other than 409 are `{"error":"<text>"}`; the status is the contract, the text is not.

Download of a Production document returns the stored bytes exactly (not the view-swapped archive), so `If-Match` is the sha256 of what the tool downloaded. `X-Saved-At` is RFC 3339 with milliseconds. A template id (`app-...`) is 422 on save.

## 2. Read: `GET /api/t/{t}/d/{doc}/download`

Also returns `ETag: "V"` and `X-Saved-At`. The version is also in `GET .../data`.

## 3. Base check (every writer)

`PartStore::apply(Change{doc,bytes,base})`: `Base::At(V)` with a different stored version is `HostError::conflict` (HTTP 409, body of section 1 with `latest`); `Base::Absent` over an existing document is 409. Check and write are one critical section per document. A write is a temp file in the same directory, fsync, rename, fsync of the directory; a leftover `*.tmp` is ignored. Implemented only in `crates/napkin-web/src/store.rs`; `napkin-host` stays wasm32-clean.

## 4. Snapshots (host-internal)

`<store root>/<tenant>/snapshots/<doc-slug>/<unix-ms>-<reason>-<hex12>.clan`. Taken for reasons `accept`, `handoff`, `export`, `conflict`, and for `interval`/`manual`/`landing` when the newest is 10 minutes or older. Before a save that replaces a version someone else saved (reason `conflict`, or a save over another person's last save), the host first snapshots the version being replaced with reason `replaced`, whatever the 10-minute rule says, so that person's work is always kept (baseline C5; `replaced` is never sent by a browser). Who made each whole-document save is kept beside the snapshots in `<doc-slug>/last-save.json` (`{version, by, name?, at}`), and the handoff-only writes a save may rebase over in `<doc-slug>/handoff-only.jsonl` (os-layer.md §14); neither is a snapshot. Keep the newest 50, never delete the newest, never list them in the library. Restore is a documented copy.

## 5. Page and open path

Stage 1: `/production/?doc=<doc>`; the page reads the tenant from `/api/session`. No `doc`: the project list is `GET /api/t/{t}/library` filtered to `app_id == "ie.napkin.production"`. New project: `POST /api/t/{t}/documents {"app_id":"ie.napkin.production","title":"<name>","client_id":"<id>"?}` answering the OpenView (`path` is the doc id), then navigate to `?doc=<path>`. No Delete in stage 1. Stage 2 (built): the page lives at `/production/d/<doc>`; `/production/?doc=<doc>` redirects there for one release (a bad id is never echoed into Location), and `/production/` alone is the project list. The page sends a `Content-Security-Policy-Report-Only` header; reports go to `POST /production/csp-report`.

## 6. Spin-off: `POST /api/t/{t}/d/{doc}/spinoff`

`{"app_id":"<target>","title":"<opt>","map":"<opt>"}` answers the OpenView. Targets from `GET .../spinoff-targets`. Production is a target for brief, research and Ideation sources and a source for Deck. Not installed: 422 `{"error":"app not installed: <app id>"}`. The new document's `source_uri` is `doc:<source doc id>@<source version>`; `data.upstream.<source doc id>` holds the source's data and decisions; pictures are links by sha256. The source's client is the new document's client. `POST /t/{t}/spinoff/production` and `POST /t/{t}/production/{project}/spinoff` are removed (404).

## 7. Library item

`GET /api/t/{t}/library` lists Production documents as any other: `{path, title, app_id:"ie.napkin.production", client:{id,name}|null, ...}`. No new field.

## 8. Session

`GET /api/session` gains `"media_base": "<https base>"|null`, never a secret. A picture with sha `h` is `${media_base}/<prefix>/<hex>`, prefix by origin (`in` uploads, `out` generated, `ads` renders), the keys `production-tool/relay/blobs.py` writes. No address is stored in the document.

## 8a. Delete, Trash, restore, purge (owner decision: restorable for 30 days)

All under `/api/t/{t}`, session required. Each agency has its own trash: another agency gets 404 on its own path and 4xx on the owner's.
- `DELETE /d/{doc}`: 200 `{"trashed":true,"restorable_until":"<RFC 3339, +30 days>"}`; 404 missing or already trashed; 400 if the id is not a `doc-` id (a template or home is never deleted).
- `GET /trash[?client=<id>]`: 200 `[{"path","trashed_at","restorable_until","title","app_id","client_id","by"}]`, newest first. `title`, `app_id` and `client_id` are what the document said when it was deleted; `by` is the signed-in person's display name (their sign-in name when they have none), recorded at DELETE time. All four are `null` for a document deleted before they were kept. `?client=` lists only that client's documents (a document with no client is in no client's Trash). One Trash page per client, for any tool, reads this; there is no permanent delete in the UI.
- `POST /d/{doc}/restore`: 200 `{"restored":true,"path":"<doc>"}`; 404 not in the trash; 409 that id is already in the library.
- `POST /trash/purge` body `{"dry_run":true}`: `dry_run` defaults to true (an empty body is a dry run); Napkin admins only, else 403; 200 `{"dry_run":bool,"older_than_days":30,"purged":["<doc>",...]}`; a dry run removes nothing.
- Trashed documents are not in `GET /library` or the client listings. Storage: `<tenant>/trash/<unix-ms>-<slug>.clan`, with its details beside it in `<unix-ms>-<slug>.json` (removed on restore and on purge).
- Stage 1 "no Delete" in section 5 is superseded: the tool may offer Delete (a new screen still needs an approved mock).

## 8b. Rename a document that is not open

`POST /api/t/{t}/d/{doc}/title` body `{"title":"<name>"}`, session required: the same host operation as an open document's `/set-title` (the manifest's title, recorded as a decision by the signed-in person), so `GET /library`, the download and a later Trash row all carry the new name. 200 `{"ok":true,"title":"<name>"}`; 400 for an empty title; 404 when the document is not in this agency's library. The document's version moves, so a copy open elsewhere meets the usual save conflict. Production's Home uses it to rename a film that is not open in this browser; an open film writes the same title through `/set-title`, and keeps it equal to Home's name, numbering included ("Name 2"). (UAT round 4: the trash dialog said "Copperell Refill 2" while the Trash said "Copperell Refill".)

## 9. Document (contract 3)

`assets[].locations` is not written and never trusted when read. An asset may carry `poster` when it is a video: this is the `sha256:<hex>` key of a JPEG image asset holding a still. That image may carry `poster_of`, the video's key, and copies the video's `rights`. Both fields are optional; readers must continue to accept older assets without them. Bytes remain external and are addressed by sha256. `client_id` unchanged; nothing else changes.

## 10. Relay (T3)

The relay has no document routes: `/clan*` and `/projects*` answered 410 `gone` for one release and were deleted on 2026-12-02 (features/pt-cleanup.clan), so they are unknown routes (404) like any other. Jobs, uploads, assets, library, config and me are unchanged (me without its old `projects` count).

## Vector format

`{vector, tenant, now, session_cookie, documents[], installed_apps?, steps[]}` (`session.json` has `variants[]` of `{media_base, steps}`). A step is a request and the response to assert: `status`, exact `headers`, and one of `body` (exact JSON), `body_base64` (exact bytes) or `body_subset` (each listed field must match). A request body is `body_base64`, `body` (JSON) or `body_size` (that many zero bytes). A document has `tenant, id, app_id, identity, template, title, bytes_base64, version, saved_at, client?`. Steps run in order against one store; a refused step leaves it unchanged.
