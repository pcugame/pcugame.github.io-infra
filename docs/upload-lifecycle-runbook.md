# Upload lifecycle deployment runbook

The API and worker image never runs `prisma migrate deploy` as a startup side
effect. Pushes build and publish an OCI-revision-labeled image, and the build
summary exposes its immutable registry digest. Production release commands accept
that `@sha256` digest only; the mutable `latest` convenience tag is never release
authority. For current production changes follow the
[deployment and recovery procedure](operations/deployment.md) and
[host pull service guide](../server/pull/README.md). The canonical Phase 1
and Phase 2 transition instructions below are historical. Their dispatch
operations and standalone Web deployment have been retired.

## Canonical asset Phase 1 (expand)

Provide the immutable `@sha256` Phase 1 API/worker image, its exact 40-character
source commit as `phase1_source_sha`, and dispatch `phase1`. Mutable tags,
including `sha-*`, are rejected. The pulled manifest digest must equal the input
digest and its OCI `org.opencontainers.image.revision` label must equal the
attested source commit before any mutation process is stopped.
The same image is used for API, workers, expand migration, backfill, inventory,
and reconciliation. It must execute `dist/phase1-release-manifest.js` and print
exactly `PCU_PHASE1_RUNTIME_V1`; this and the five Phase 1 worker entries are
verified before the current deployment is stopped. Phase 1 deliberately does not
start the project-publication worker and keeps the master-compatible
`projects.status = PUBLISHED` default. Keep the existing legacy-compatible web
deployed throughout the observation window. The workflow
performs, in order:

1. drain API and every worker while leaving PostgreSQL online;
2. write a legacy-row audit, a PostgreSQL custom-format backup plus SHA-256, and a
   Garage object/multipart inventory snapshot;
3. verify the master migration baseline and apply only the expand migration;
4. start the Phase 1 API/workers, then drain them for a dry-run and resumable apply
   backfill;
5. take a new Garage inventory and verify reconciliation (only the newly reset
   24-hour fallback-observation window may remain blocked);
6. restart Phase 1, verify canonical-first reads, and persist the exact observation
   start in `cutover-state/phase1-observation`.

Backfill progress, failures, and reports live under `cutover-state/`. Do not delete
them between retries. The compiled CLI is idempotent and resumes from its progress
file; do not use the TypeScript source runner in production.

## Project video order expansion

`20260821800000_project_video_order_expand` is a later additive Phase 1
migration. It adds nullable `assets.video_sort_order`, backfills each existing
READY project VIDEO by `created_at, id` into slots `0..4`, and refuses to run if
any READY VIDEO is not exclusively project-owned or a project has more than five
READY videos. It also exempts VIDEO from the existing one-active-upload-per-kind
project fence so that distinct video slots can upload concurrently. It does not
perform the separately approved IMAGE-to-VIDEO data correction.

For this release, drain VIDEO mutations, take the normal PostgreSQL backup, apply
the additive migration with the Phase 1 release runtime, and verify every legacy
READY video has a unique project slot. Confirm the expected inventory before
maintenance (currently 133 READY videos across 133 projects, at most one per
project, and no active VIDEO upload). Do not run the Phase 2 contract as part of
this rollout.

If the new runtime must be rolled back before the contract boundary, leave VIDEO
mutations drained. The nullable column is safe for the prior runtime to ignore,
but uploads must remain disabled until the new runtime is restored. Do not revert
the additive schema or apply the IMAGE-to-VIDEO correction during this rollback.

## Project materials and reviewed canonical correction

`20260821900000_project_material_kind_expand` adds DOCUMENT and ATTACHMENT;
`20260821910000_project_material_constraints_expand` applies the dependent
constraints in a separate transaction. Deploy compatible Phase 1 API, validation
worker, and web before recording either kind. Materials use only a protected
ORIGINAL and forced attachment downloads. The combined limit is five READY or
reserved materials per project, each at most 50 MiB. A web client receiving no
`materialMaxCount` / `materialMaxBytes` upload configuration disables the new upload controls.

The compiled correction CLI keeps preparation online and applies the reviewed
manifest only during a mutation drain. Use the same immutable, revision-verified
Phase 1 image for correction, migrations, backfill, and reconciliation. The
`correction` release command enforces a real 2 GiB container memory limit; poster
conversion additionally runs one isolated child at a time with a 180-second
limit, at most 80 million pixels and 320 MiB decoded pixels. Normal upload limits
are unchanged.

```bash
./deploy.sh correction investigate --candidates=/release-state/candidates.json --manifest=/release-state/correction.json
./deploy.sh correction prepare --manifest=/release-state/correction.json
./deploy.sh correction protect --manifest=/release-state/correction.json
```

Candidates require exact original SHA-256, owner, kind and video order. Previously
unregistered sources and byte-identical aliases require an evidence artifact and
its hash. The prepared manifest fixes newly reserved asset IDs and every output.
Keep it and its printed canonical JSON SHA-256 immutable for review. The printed
hash is over canonical JSON, not over the pretty-printed file bytes. Repeat
`protect` if preparation or review is prolonged; prepared copies and generated
outputs remain tracked in relocation and cleanup records.

After explicit approval of that prepared manifest, drain writes, take a database
backup and fresh object inventory, and preserve all prior backfill progress and
failure files. Apply requires both the actual drain and the CLI attestation:

```bash
./deploy.sh drain
./deploy.sh backup before-canonical-correction
./deploy.sh inventory /release-state/before-correction.json
./deploy.sh correction apply --manifest=/release-state/correction.json --expected-hash=REVIEWED_CANONICAL_JSON_SHA256 --writes-drained --receipt=/release-state/correction-receipt.json
```

Apply locks project owners before assets and references, compares complete
snapshots and upload reservations, verifies original and prepared bytes, and
commits all items together. A failed transaction leaves original asset state
unchanged. The separate receipt preserves the approved manifest for idempotent
retry. Existing public source objects remain intact; duplicate aliases attach to
the proven existing asset through committed relocation records.

Resume canonical backfill using its existing progress file without reset. Take a
fresh inventory and require every non-observation reconciliation blocker to be
zero, including unknown objects, incomplete cleanup/relocation and duplicate
ownership. Resume the compatible Phase 1 runtime, verify public/admin paths, and
record the precise image digest, source revision and observation start with
`mark-read-cutover`. This release does not wait 24 hours or apply the Phase 2
contract. After material data exists, legacy runtime rollback is refused; keep
writes drained on failure and repair using a compatible runtime.

## Canonical asset Phase 2 (contract)

After at least 24 hours with zero fallback telemetry, dispatch `phase2` with the
final API/worker `@sha256` digest from the exact contract commit. Do not publish
the final web first. The protected cutover workflow verifies the final artifact,
drains API and all workers, takes the backup and inventory, then builds, tests,
stamps, and publishes the final web from its own `GITHUB_SHA` while mutations
remain drained. Only that same authorized workflow execution may proceed to the
web marker gate, contract preflight, destructive DDL, final runtime, and smoke.
Its root
`release-sha.txt` must contain exactly the 40-character commit SHA followed by one
LF. The server rejects redirects, HTML/error bodies, added whitespace, wrong
lengths, non-200 responses, and responses that exceed the five-second timeout.
The workflow retries this exact check for at most five minutes to allow Pages
publication to converge; expiry leaves the API/workers drained and does not apply
the contract.
Both this workflow and the standalone **Deploy Web to GitHub Pages** workflow use
the repository-wide `production-object-cutover` concurrency group with
`cancel-in-progress: false` and the production environment approval. Therefore a
standalone publication cannot replace `release-sha.txt` between exact-SHA
verification and contract DDL. Contract preflight and destructive DDL remain
blocked until the marker matches.

Both production workflows fail unless they run in
`pcugame/pcugame.github.io-infra` from its exact `master` default branch. Before
publishing, they also query the GitHub API and fail closed unless
`pcugame/pcugame.github.io` is active with `master` as its default branch and
classic branch protection restricts pushes to one actor. Configure the repository
variable `PAGES_DEPLOY_ACTOR` to the login owning `PAGES_DEPLOY_TOKEN`; that token
must be able to read repository/branch-protection metadata and publish contents.
Protection must apply to administrators, forbid deletion, allow the sole actor's
force publication, and contain exactly that user with no team or app push actor.
This is required because the external Pages repository does not share this
repository's workflow concurrency lock.

Then copy the exact server-side
`read_cutover_at` value into the Phase 2 workflow input and enter
`I_ATTEST_24H_ZERO_FALLBACK`. The workflow rejects timestamps under 24 hours, stale
attestations, or values that differ from the server record. After any production
environment approval delay, the server re-reads the record and recomputes the age
from its own clock immediately before drain; it accepts only 24 hours through 31
days. It then drains again,
takes another DB backup and Garage snapshot, runs the object-aware contract
preflight, applies the contract, verifies its durable `_prisma_migrations` record,
and starts the Phase 2 runtime with all six workers, including project
publication. The contract changes the project default to `DRAFT` only after the
final web has been verified; a Phase 1 observation can therefore never expose the
new submission lifecycle to an incompatible web build.

The Phase 1 observation record stores both `phase1_api_image` and
`migration_image`, their resolved digests, the local image ID, and the OCI source revision. Recording
fails unless API and migration references are identical, and Phase 2 checks both
reference and resolved-digest equality again before draining. It also requires
the currently running Phase 1 API to retain that exact image ID and source label.
`--reset-observation` atomically zeroes every
existing non-empty compatibility metric scope and refreshes its observation time,
while also ensuring a `scope=''` seed exists for every known producer. A stale or
nonzero scope therefore cannot survive reset unnoticed.

The contract is a destructive DDL boundary. After it is recorded, old-image
automatic rollback is forbidden even if health or smoke tests fail. Recover with a
forward fix, or with an explicitly authorized PostgreSQL backup restore followed
by Garage state reconciliation. The workflow permits an old-image rollback only
when the additive Phase 1 runtime fails before contract. A fresh database, a
master-only database, or a mismatched runtime/schema phase fails closed.
For a corrected image after this boundary, dispatch `phase2-forward-fix` with
`I_ACKNOWLEDGE_CONTRACT_FORWARD_FIX`; that path first verifies the contract's DB
record and never executes legacy preflight code or an old-image rollback.

The sole pre-contract rollback is also identity-fenced. Immediately after the
Phase 1 artifact preflight, the workflow records the currently running API image
ID and a random cutover nonce in a mode-0600 server file. A rollback must present
that nonce and resolve its local convenience tag to the exact recorded image ID;
the authorization is atomically consumed before replacement begins and deleted
after success. A forged or retargeted `rollback-*` tag has no authority, and a
consumed nonce cannot be retried.

Final production smoke tests require a healthy authorization API and exercise
the NAS public origin with GET, HEAD, 304, 206, and 416. Isolated integration
tests stop the API and verify that both read gateways deny access. Do not inject
API outages into production. Nginx and Garage serve bytes, while the API checks
current access on every request.

Protected downloads use a distinct browser origin configured by
`S3_PROTECTED_DOWNLOAD_SIGNING_ENDPOINT`. The API authorizes the request and
issues a 60-second opaque file grant, but never relays object bytes. The NAS
protected-download proxy checks the grant and current permissions through an
authenticated API subrequest, then uses a freshly signed upstream locator. It
preserves Range and conditional headers and accepts only GET/HEAD. Existing
signed object URLs also require current authorization. It logs no capabilities
and marks successes and errors `private, no-store`. API outages deny even
previously issued grants. Keep this origin distinct from internal Garage,
UploadPart, the public website origin, Garage admin, and raw NAS filesystems.

Configure the S3-compatible bucket lifecycle to expire incomplete multipart uploads
after an operator-approved retention period. This is defense in depth for uploads
that die before an `uploadId` reaches PostgreSQL; it does not replace the application
abort-task worker or its alerting.

During rollback, do not restore an old writer while the new schema's claim workers
are active. Stop and drain the new API first, disable maintenance, and only then
switch traffic. Preserve `upload_intents`, `multipart_abort_tasks`, and
`orphan_objects`; deleting those tables or rows can turn recoverable objects into
untracked storage residue.

## Worker and request-path expectations

Business transactions commit pointer changes and their deletion/abort outbox rows
atomically. After commit, request handlers only call the context-owned wake method;
they do not wait for the global backlog. Repeated wakes are coalesced into one
active worker and at most one pending pass. Worker failures are emitted through the
context logger and retried by later wakes or the periodic maintenance schedule.

Persisted ownership leases use the PostgreSQL clock as their sole source of
truth. Claim, active-lease checks, renewal, takeover, and token-fenced final
mutations must compare against `clock_timestamp()`, and lease deadlines must be
derived as database time plus a duration in the same statement or transaction.
Application `Clock` values remain valid for business TTLs, retry/backoff
scheduling, and observations, but must never decide whether a persisted owner is
still active. Consequently, changing an API process clock must neither steal nor
revive an upload-intent, multipart-abort, idempotency, game-upload part,
game-upload completion/recovery, or orphan-deletion lease.

An expired token is stale even when no replacement owner has claimed the row
yet. Renewal and every token-owned final mutation must fail closed after database
expiry. Operators must not clear or extend lease columns manually to recover a
worker; allow the normal PostgreSQL-time takeover path to fence the previous
token or generation.

Orphan and upload-intent workers claim at most 50 rows and collect one immutable
reference inventory for the entire claimed batch. A malformed WebGL pointer makes
the affected buckets fail closed. Do not bypass this check to clear a backlog;
repair the pointer first and allow a later worker pass to converge.

## Critical untracked multipart cleanup failure

Alert on either of these context-local signals:

- log event `untracked_multipart_cleanup_unrecoverable` at fatal level;
- `untrackedMultipartCleanupFailureCount()` increasing above zero.

This event means a newly created multipart upload could neither be aborted in
object storage nor recorded in `multipart_abort_tasks`. The originating request is
failed and its `key`, `uploadId`, `reason`, storage error, and database error are
preserved in the log event. Treat it as storage residue with no application queue
record:

1. Record the exact bucket, key, and upload ID from the fatal event.
2. Restore PostgreSQL and object-storage connectivity before retrying cleanup.
3. Abort that exact multipart upload using the storage administration interface,
   then verify it no longer appears in the multipart listing.
4. If an immediate abort is unsafe or unavailable, insert an operator-reviewed
   durable abort task for the exact target and verify the maintenance worker claims
   it. Do not substitute a broad prefix deletion.
5. Correlate the failed HTTP mutation and confirm that no session/pointer row was
   committed for the untracked upload.

Prompt abort failures logged with
`tracking=durable-abort-task-committed` are different: the repository transaction
already committed the exact durable abort task. Verify the task remains queued and
the worker is progressing; those failures do not by themselves invalidate the
already committed business response.

## Browser uploads and storage checks

The web client uses the [Uppy React hooks](https://uppy.io/docs/react/) for
file selection and [XHR Upload](https://uppy.io/docs/xhr-upload/) for signed
PUT requests. Uppy runs in the browser. It needs no Companion service or
vendor account. The application owns the durable session, checksums and
receipt manifest. New project submissions stage selected files locally
until the user starts the upload.

On resume, list the stored parts through the session status endpoint. The
browser requests signatures for up to eight missing parts at a time and runs
up to two PUTs concurrently per file. Preserve the signed headers exactly.
Reapply the protected bucket CORS policy with the Garage init job after
upgrading. Check the PUT preflight and exposed `ETag` and `Retry-After` headers
from the web origin. A successful PUT without an accessible ETag cannot
complete the session. The browser honors an exposed retry delay on a storage
429. If the proxy rejects a request before Garage can send CORS headers, the
browser reports a network failure and the client uses bounded backoff.
A storage 401 or 403 refreshes
the affected signatures within the session's refresh budget. Confirmed
parts are reused and completion sends receipts in part-number order.
Wait for `READY` before treating an upload as usable.

Application PostgreSQL connections set `timezone=UTC` at startup and preserve
existing connection options such as `search_path`. This keeps UTC timestamps
in Prisma `DateTime` columns comparable to `clock_timestamp()` even when the
server defaults to local time. Check the effective session time zone if
allocations expire immediately or workers unexpectedly lose a validation lease.

### Upload compatibility during release

The API starts before the new Pages build is published. The nine project and
exhibition creation URLs used by the `ccd8f4ba` web client remain available.
The server derives owner and kind from each URL, requires the existing
`clientUploadId` and validates the same source identity as the unified create
route. Retrying either way returns the same durable session. Signing, completion,
status and cancellation continue to use the shared session URLs. Keep these
routes through the transition for users with an open tab or a pending retry.

## Recovering a lost direct-upload creation response

Send JSON to `POST /api/admin/direct-asset-upload-sessions` for every asset.
Include `owner` (a `type` of `PROJECT` or `EXHIBITION` and a positive `id`),
`kind`, a `clientUploadId` UUID and the file metadata and source proof defined
by `DirectAssetUploadCreateRequestSchema`. Only `IMAGE` and `POSTER` support
exhibition ownership. `voteId` belongs to an exhibition poster and a
`submissionItem` belongs to a project.

Deploy the API and web client together. The previous per-kind create URLs
are retired. Refresh tabs running the previous client before starting a new
upload. Status, recovery lookup, part signing, completion and cancellation
retain their URLs and existing session IDs. The stored recovery record keeps
the owner and kind next to the request so a reload can reconstruct the new body.

Persist the ID and request **before** sending it. Reuse both when retrying
the same logical operation. Start an intentional new upload with a new ID,
even for identical bytes. Keep this ID separate from the screen's operation
key and from the source identity.

The durable identity is `(authenticated user, clientUploadId)` across all direct
upload kinds and owners, including exhibition/voting posters and submissions.
A replay returns the reserved session with its current `state` and never issues
another CreateMultipart request. A different normalized request under that ID
returns `409 IDEMPOTENCY_CONFLICT`. Owner, kind, name, size, MIME, source proof,
vote and submission item/token are bound to the ID. Current owner write policy
is checked on lookup and replay; the final reservation still checks project
policy under the existing transaction locks. Another user's ID does not expose
that user's operation, even to an administrator with access to the same owner.

`GET /api/admin/direct-asset-upload-creations/:clientUploadId` returns either
`{status: "NOT_OBSERVED", clientUploadId}` or
`{status: "OBSERVED", session: <creation result>}`. Creation/replay results include
`clientUploadId`, `sessionId`, `owner`, `kind`, `state` and multipart configuration.
This lookup reads only the DB, so an S3 ListParts outage cannot hide a committed
creation result. Use the existing session status route for the current part list.

- `ALLOCATING`: reservation committed; external allocation is unresolved.
- `UPLOADING`, `COMPLETING`, `VERIFYING`, `READY`: session confirmed; follow the
  existing session lifecycle (`READY` is terminal success).
- `REJECTED`: allocation or later processing failed; the same ID keeps that result.
- `CANCELLED`, `EXPIRED`: operation closed; the same ID cannot reopen it.

`NOT_OBSERVED` is a point-in-time observation, including a POST transaction that
has not committed yet. A lookup/transport error carries no final operation
outcome. Retry the original POST with the same ID and body, or repeat lookup;
do not silently generate a new ID on absence, timeout, or connection failure.
Keep terminal identities for the life of their session rows. Existing owner
removal may remove these rows; IDs must never be recycled after owner removal.

The inserting request alone calls S3 after the reservation commits. An ambiguous
S3 create error closes the row as `REJECTED`; unknown multipart uploads are
reaped through the existing age-fenced inventory and durable abort queue. A
process stop after reservation, or a DB failure after S3 creation, can leave
`ALLOCATING`. Replays observe it without repeating S3 creation. Existing DB-clock
expiry eventually closes it as `EXPIRED`, then inventory recovery queues any
untracked multipart. A lost DB acknowledgement may instead leave `UPLOADING`;
lookup/replay returns that committed state. Cancellation and a late allocator
remain fenced by the existing conditional setAllocated and abort-task path.
No atomicity between PostgreSQL and S3 is claimed. If inventory is temporarily
unavailable, its later maintenance pass retries cleanup; bucket multipart expiry
remains the documented defense in depth. For a draft submission, preserve the
existing item/token and retry/rebind procedure when starting an intentional new
upload after termination.

Apply additive migration `20261014000000_upload_creation_identity` before the new
API runtime, through the established reviewed release and migration gates.
Both new columns are nullable, existing rows retain NULL, and old writers can
coexist without backfill or external-resource migration. The paired-field CHECK
and user/ID unique index are installed in one SQL transaction. The index applies
only to new identities because PostgreSQL permits multiple NULLs; there is no
legacy identity reconciliation. Do not modify historical migrations or bypass
forward recovery after a migration attempt. This contract does not change worker,
submission, or deployment ownership.

## Multi-engine game and web build review

The API retains the existing `GAME` and `WEBGL` kinds and direct multipart uploads.
`BUILD_PACKAGE_REVIEW_ENABLED` defaults to `false`. With the flag off, new jobs
use the previous GAME ZIP and Unity WebGL layout rules. The worker still leaves
previously reviewed generations for a review-enabled worker.

### Deployment and recovery

1. Back up the database and use the normal release migration gates. Ship both
   `20261016000000_build_review_state_expand` and `20261016000100_build_review_expand`
   before any updated API or worker starts, even if review is initially off. The
   first commits the enum value used by the second. The second adds reviews,
   binds file access grants to reviews, replaces the active slot index and updates
   the submission trigger. Plan a window for the index rebuild and table locks.
   Check the applied migration names. Later migration timestamps can already be
   present on an upgraded Uppy installation.
2. Keep Prisma connections on UTC. The existing adapter appends `-c timezone=UTC`
   to the connection options. Worker leases compare database time against UTC
   timestamps. Check the connection setting if valid jobs immediately lose leases.
3. Deploy the API image, GAME validation worker, WebGL worker and other consumers
   together. Confirm the [UE inspector](../tools/ue-inspector/README.md) check
   passed for the release image on your target architecture. Deploy a web client
   that recognizes `AWAITING_REVIEW`. Old workers
   can claim an approved `VERIFYING` session without the new checks. Drain them
   before switching the common runtime setting to `BUILD_PACKAGE_REVIEW_ENABLED=true`.
   Verify `GET /api/public/upload-config` returns `buildPackageReviewEnabled: true`.
4. Verify that a known Unity ZIP still works. Submit a test ZIP with two canvas
   HTML files, observe the review queue, choose an entry, and check that only a
   new successful validation makes the asset ready. Exercise rejection and
   cancellation with disposable test data. Dedicated browser playback also needs
   `WEBGL_PLAY_ENABLED` and the configured isolated asset origin and gateway.
   External connection approval remains a separate operation.
5. To disable new inspections, pause intake and finish pending decisions while
   all workers still support review. Wait for approved generations to leave
   `VERIFYING`. If the setting was disabled early, enable the same release on the
   worker fleet again and let validation resume. Leave the expanded database
   intact. Use forward recovery after a migration attempt. Never mark a source
   READY manually or remove a protected source to release a slot.

Use this read-only query to identify held jobs and approved rechecks.

```sql
SELECT s.id, s.project_id, s.kind, s.generation, s.state,
       r.decision, r.created_at, r.decided_at, s.validation_lease_until
FROM asset_upload_sessions AS s
LEFT JOIN build_reviews AS r ON r.session_id = s.id AND r.generation = s.generation
WHERE s.state = 'AWAITING_REVIEW'
   OR (s.state = 'VERIFYING' AND r.decision = 'APPROVED')
ORDER BY r.created_at;
```

### Operator decisions

- `PASS` means the structural checks recognized a supported export. `REVIEW`
  releases the worker lease and holds the immutable source without expiring it
  under the ordinary upload TTL. The submission item remains `VERIFYING` and
  carries `awaitingReview`. Students can return to the saved draft. Monitor the
  oldest pending review and protected bucket space.
- ADMIN and OPERATOR can open `/admin/build-reviews` or the project-specific
  panel. The queue shows the oldest 100 requests. Inspect the evidence, file
  list and entry candidates. Approval and rejection both require a reason.
  The student sees the rejection reason. Never open untrusted executables on
  an operator workstation. Structure checks do not establish malware safety.
- Request a protected source through the panel. The file service accepts the
  explicit review download target and rechecks the staff session, source,
  generation, ban and pending decision on issue, renewal and gateway access.
  Downloads use a short-lived file token. Do not share it or copy it into logs.
- Approval returns that generation to `VERIFYING`. The worker streams the same
  original again, checks identity, ZIP bounds, entry and required resources, and
  commits through the existing project and generation checks. Draft web files
  stay protected until the normal publication job copies them. A review cannot
  authorize a different file, bypass an explicit structural rejection, approve
  external network origins or publish a draft directly.
- Rejection or owner cancellation releases the slot and queues durable cleanup.
  A confirmed rejection allows an explicit replacement ZIP. Repeating the same
  decision is idempotent. On HTTP 409 refresh the record before deciding again.
  Infrastructure failures use the existing worker retry and retention policy.

See [validation scope and local checks](architecture/upload-validation.md#다중-엔진-빌드-검사)
for fixtures and the limits of the current engine adapters.
