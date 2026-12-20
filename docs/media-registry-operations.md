# Media Registry Operations, Activation & Rollback Strategy

This document defines the operational model for Det 7:e Gunget's Phase 3 / 3.1 / 3.1.1 / 3.2A / 3.2B / 3.2B.1 / 3.2C media registry (`media_assets` and `media_references`), covering strict configuration validation, authoritative project-scoped Blob credential selection, fail-closed storage ownership, full-table schema validation boundaries, provider/store-scoped reconciliation, custom-storage ownership drift handling, Vercel Blob upload callback authentication, capability-driven upload routing, direct/fallback upload integrity, stable upload-operation recovery, multi-instance CAS lease concurrency, direct-upload binding, and Phase 4 prerequisites.

---

## 1. Runtime Activation, Validation & Rollback Modes (`MEDIA_REGISTRY_MODE`)

Runtime registry hooks in `server/utils/media/registry.ts` are controlled by `MEDIA_REGISTRY_MODE` (optional; defaults to `auto` when both `MEDIA_REGISTRY_MODE` and legacy `MEDIA_REGISTRY_ENABLED` are unset):

### Supported Values & Compatibility Aliases
- `MEDIA_REGISTRY_MODE`:
  - `auto` (default when unset): Pre-migration compatible.
  - `disabled` (alias: `off`): Explicit zero-data-loss rollback/kill-switch; executes zero registry SQL queries.
  - `required` (aliases: `enabled`, `strict`): Strict post-migration mode; unmigrated schemas throw `MediaRegistryStateError('MEDIA_REGISTRY_UNMIGRATED')`.
- Legacy `MEDIA_REGISTRY_ENABLED`:
  - `true` | `1` | `on` (compatible with `auto` / `required`).
  - `false` | `0` | `off` (maps to `disabled` when `MEDIA_REGISTRY_MODE` is unset).
- **Strict Rejection (R31-08):**
  - Any unrecognized non-empty value in `MEDIA_REGISTRY_MODE` or `MEDIA_REGISTRY_ENABLED` throws `MediaRegistryConfigError('MEDIA_REGISTRY_INVALID_CONFIG')` — never silently falls back to `auto`.
  - Contradictory settings (e.g., `MEDIA_REGISTRY_MODE=disabled` with `MEDIA_REGISTRY_ENABLED=true`, or `MEDIA_REGISTRY_MODE=required` with `MEDIA_REGISTRY_ENABLED=false`) throw `MediaRegistryConfigError('MEDIA_REGISTRY_CONFLICTING_CONFIG')`.

### Behaviour Matrix
| Mode | 0/2 tables (unmigrated) | 2/2 tables (migrated) | Partial/inconsistent schema | Unexpected DB/tx error |
| :--- | :--- | :--- | :--- | :--- |
| `auto` (default) | No-op (`unmigrated`) | Active (`ready`) | **Throws `MEDIA_REGISTRY_PARTIAL_SCHEMA`** & rolls back | **Propagates** & rolls back |
| `required` | **Throws `MEDIA_REGISTRY_UNMIGRATED`** | Active (`ready`) | **Throws `MEDIA_REGISTRY_PARTIAL_SCHEMA`** & rolls back | **Propagates** & rolls back |
| `disabled` | No-op (`disabled`, 0 queries) | No-op (`disabled`, 0 queries) | No-op (`disabled`, 0 queries) | Not invoked |

### Schema Validation Boundaries (R31-05)
- **Ordinary CMS saves (`syncMediaSlotsIfReady`, `removeAllEntityMediaReferencesIfReady`):** Perform a single lightweight `sqlite_master` table check per transaction (`fullSchemaCheck: false`) to avoid repeated `PRAGMA` introspection overhead on every save while still rejecting 1/2-table partial schemas and propagating DB failures.
- **Initialization, Reconciliation & Readiness (`validateMediaRegistrySchema`, `runMediaReconciliation`):** Run the complete material schema contract (`fullSchemaCheck: true`), validating all 25 `media_assets` columns, all 9 `media_references` columns, all 3 critical **full-table** `UNIQUE` indexes (`media_assets_identity_unique`, `media_assets_upload_op_unique`, `media_references_unique` with `unique === 1` and `partial === 0` — partial unique indexes are rejected per `F311-05`), and the required `media_references.media_asset_id -> media_assets.id ON DELETE CASCADE` foreign key.

### Emergency Rollback Strategy (Zero Data Loss)
1. Set `MEDIA_REGISTRY_MODE=disabled` (and unset any conflicting `MEDIA_REGISTRY_ENABLED=true`).
2. Content create/update/delete routes bypass registry hooks with zero registry queries while preserving `media_assets` and `media_references` tables intact (never drop tables during rollback).
3. After resolving the issue, restore `MEDIA_REGISTRY_MODE=auto` or `required` and run store-scoped `runMediaReconciliation(..., mode: 'initialize')`.

---

## 2. Fail-Closed Storage Ownership vs Trust Separation (R31-01 / R31-02)

Four concepts are strictly separated:
1. **Owned (`MANAGED_STORAGE`):** Explicitly managed by this project and eligible for logical lifecycle/retention tracking. Requires affirmative project-specific configuration:
   - `MEDIA_OWNED_BLOB_HOSTS`: Comma-separated valid `.blob.vercel-storage.com` hostnames.
   - `VERCEL_BLOB_STORE_HOST`: Single valid `.blob.vercel-storage.com` hostname.
   - `MEDIA_OWNED_STORAGE_HOSTS`: Optional comma-separated explicitly owned non-Blob storage hostnames (e.g. future R2/S3 custom domain).
   - Project-scoped Vercel Blob token variables ONLY (`BLOB_READ_WRITE_TOKEN`, `DETSJUNDEGUNGET_BLOB_READ_WRITE_TOKEN`, `DETSJUNDEGUNGET_READ_WRITE_TOKEN`, matched case-insensitively) via the single authoritative selector in `server/utils/blob.ts` (`resolveProjectBlobConfig` / `requireProjectBlobConfig`). Unrelated `*READ_WRITE_TOKEN` env variables from other projects are never scanned or selected; malformed tokens, malformed store hosts, and conflicting multi-store configurations fail closed (`F311-01`).
2. **Trusted (`isTrustedMediaUrl`):** Permitted for display or supported server-side image processing (`TRUSTED_MEDIA_HOSTS`, `MEDIA_PUBLIC_BASE_URL`, site-owned domains). **Never** automatically promoted to owned `MANAGED_STORAGE`.
3. **External (`EXTERNAL_PROVIDER`):** Third-party hosts (Spotify, YouTube, Spreadshirt, trusted-but-unowned CDNs). Readable/usable by the app; never managed by retention.
4. **Unknown / Ambiguous (`UNKNOWN_REQUIRES_REVIEW`):** Any `.blob.vercel-storage.com` URL when ownership configuration is empty, malformed, incomplete, or points to a different store. Fails **closed**: URL remains readable, asset is automatically protected (`[AUTO_OWNERSHIP_PROTECTION] ...`) and excluded from managed retention.

---

## 3. Provider- and Store-Scoped Reconciliation & Ownership Drift (R31-03 / R31-04)

- Application-wide reference discovery (`discoverApplicationMediaSnapshot`) is strictly separated from provider-specific physical inventory verification.
- A complete single-store inventory (`providerInventoryScope: 'complete-for-store'`) establishes completeness **only** for its `(storageProvider, storeNamespace)`. Managed references in other stores or providers (e.g., Store B or local uploads when scanning Store A) are reported in `outOfScopeReferencedManagedKeys` — never as `missingReferencedKeys` — and are never mutated during Store A initialization.
- Empty provider listings retain their declared `getInventoryScope()` scope. Prefix-limited, interrupted, unavailable, or ambiguous inventories never produce missing-object/orphan classifications or initialization mutations.
- **Usage vs Ownership Separation (`F311-02`):** Genuine application usage is tracked independently of ownership classification; referenced objects with `UNKNOWN_REQUIRES_REVIEW` or drifted ownership are reported in `inScopeReferencedUnknownKeys` and are never included in `unreferencedProviderKeys` cleanup candidates.
- **Ownership Drift (`ownershipDriftItems`, `R31-04` / `F311-03`):**
  - `MANAGED_STORAGE -> UNKNOWN_REQUIRES_REVIEW` and `MANAGED_STORAGE -> EXTERNAL_PROVIDER` (including custom-storage identity changes): Reported in `dry-run` with zero mutations; immediately tightened and auto-protected during `initialize` while preserving manual administrator protection, historical `media_references`, and metadata.
  - `UNKNOWN_REQUIRES_REVIEW -> MANAGED_STORAGE` and `EXTERNAL_PROVIDER -> MANAGED_STORAGE` (ownership restored): Reported in `dry-run` with zero mutations; requires deliberate opt-in `allowOwnershipRestoration: true` during `initialize` and **never** silently removes administrator-applied manual protection.
  - Unchanged repeat `initialize` runs execute **zero** modifying SQL statements.

---

## 3.1 Vercel Blob Direct Upload & Completion Callback Authentication (Phase 3.2A / 3.2B)

- Handled by `server/utils/blobUploadHandler.ts` (invoked by `server/api/admin/blob-upload.post.ts`) using `@vercel/blob/client` `handleUpload()` and `requireProjectBlobConfig()`.
- `blob.generate-client-token`: Requires an authenticated CMS administrator session (single verified `requireAdminAuth` call per token request), enforces `validateDirectUploadPathname` (`media/` namespace + allowed extensions), 50 MB size limit, `ALLOWED_DIRECT_BLOB_CONTENT_TYPES`, `addRandomSuffix: true`, and reserves `PENDING_UPLOAD` in `media_assets` when `uploadOperationId` is supplied (rejecting already-completed operation IDs with `409`).
- `blob.upload-completed`: Does not require administrator cookies; requires a valid HMAC-SHA256 `x-vercel-signature` verified by `@vercel/blob/client` against the project-scoped Blob token, validates that `blob.url` belongs to the configured project Blob store and satisfies pathname policy, and synchronizes `media_assets` idempotently via atomic CAS.
- Strict error classification: malformed requests return `400`/`415`, auth/signature failures return `401`/`403` (strictly before `onUploadCompleted` executes), config/schema errors return `500`/`501`, and unexpected persistence failures or unrelated `RangeError`s inside authenticated callbacks return retryable HTTP `503` (`CALLBACK_PERSISTENCE_ERROR`).

## 3.2 Direct & Fallback Upload Integrity, Capability Routing, Recovery & Concurrency (Phase 3.2B / 3.2B.1)

- **Capability-Driven Upload Routing (`F32B-01`, `GET /api/admin/upload-capabilities`, `app/utils/upload-client.ts`):**
  - Because `@vercel/blob/client` (`dist/client.js:398`) discards HTTP status codes and response bodies on token-retrieval failures, `useAdminUpload()` queries authenticated `GET /api/admin/upload-capabilities` (`resolveAdminUploadCapabilities()`) BEFORE invoking `@vercel/blob/client`.
  - Server-local upload (`/api/admin/upload`) is selected ONLY when explicitly authorized (`mode: 'server_local'`, `localFallbackAllowed: true` in unconfigured local dev or isolated E2E). Production/Vercel runtimes, auth failures (`401`/`403`), invalid/conflicting Blob configs (`500`), and any SDK/remote/verification error NEVER fall back to `/api/admin/upload`.
- **Stable Client Operation Identity (`F32B-02`, `app/utils/upload-operation-id.ts`):**
  - `UploadOperationTracker` keeps operation IDs strictly in memory (15-min TTL, zero `localStorage`/`sessionStorage`), scoped by `(contextKey, userScope, fileFingerprint)`, preserving IDs across uncertain/retryable failures (lost responses, network errors, `502`/`503`/`504`, `408`/`429`, retryable `409`) and clearing/rotating on success, cancellation/reset, definite non-retryable rejection, or expiry.
  - Wired across `useAdminUpload.ts`, `PendingMediaDraft` (`songs.vue`, `news.vue`), `BatchUploadModal.vue`, `GigPosterModal.vue` (`saveAsOfficialPoster` & `publishStory`), and `FanPhotoUploadModal.vue` (clears on file change, email change, modal close/reset, or success).
- **Typed HTTP Error Propagation (`F32B-03`):**
  - `adminUploadHandler.ts`, `fanUploadHandler.ts`, `blobUploadHandler.ts`, and `verify-upload.post.ts` re-throw typed `AdminUploadError`/`FanUploadError` (`422 UPLOAD_INTEGRITY_MISMATCH` / `UPLOAD_UNVERIFIED`, `409 UPLOAD_OPERATION_IN_PROGRESS`), `BlobConfigError`, and registry config/state errors before generic `500`/`503` catch blocks, ensuring mismatched or unverified completed assets cannot be treated as successful uploads.
- **Independent Recovery Integrity Evidence (`F32B-04`, `verifyRecoveredStorageObject()`):**
  - Strictly separates expected/retry-payload metadata from independently established stored-object evidence (`head.sha256` or fetched stored bytes). `media_assets.sha256` is `null` on `PENDING_UPLOAD` placeholders and NEVER populated from an incoming retry payload.
  - Images recovered from providers omitting `head.sha256` (e.g. Vercel Blob) are fetched and inspected via `inspectImageBuffer()` + SHA-256 comparison: same-size different-content or corrupted objects become `MISMATCH` (`REQUIRES_REVIEW`, HTTP `422`); transient fetch failures keep `PENDING_UPLOAD` intact (releasing the lease) and return retryable `503 UPLOAD_VERIFICATION_UNAVAILABLE` so retries recover cleanly; missing fetchers preserve `UNVERIFIED` (`UPLOADED_UNVERIFIED`, HTTP `422`).
  - Non-image uploads (audio/video/PDF up to 50 MB) verify via provider `headObject` metadata without downloading full binaries, persisting `sha256: null` when the provider omits it.
- **Multi-Instance CAS Leases & Fan Submission Deduplication (`F32B-05`, zero schema migration):**
  - `reserveOrRecoverUploadOperation()` stores `attemptToken` + `leaseExpiresAt` (default 30s) inside `media_assets.admin_note` (`[UPLOAD_OP_META]`). Concurrent requests for the same in-flight `PENDING_UPLOAD` receive retryable `409 UPLOAD_OPERATION_IN_PROGRESS` instead of issuing a second `provider.upload()`; pre-write storage failures release the lease immediately (`releaseUploadOperationLease`) for instant retry; expired leases are taken over via atomic CAS.
  - Conditional-write-capable providers (`supportsConditionalWrite: true`) additionally receive `ifNoneMatch: true` on `provider.upload()`.
  - Fan Central derives a deterministic primary key `fan_submissions.id` (`deriveDeterministicFanSubmissionId(uploadOperationId)`) so concurrent retries atomically converge on exactly one `fan_submissions` row even across multiple server instances or when `MEDIA_REGISTRY_MODE=disabled`.
- **Direct-Upload Operation Binding (`F32B-06`):**
  - `doesObjectKeyMatchExpectedDirectPathname()` validates reserved `expectedPathname` against actual resulting object keys (strictly accounting for Vercel Blob `addRandomSuffix: true` while rejecting unrelated filenames, directory changes, or extension changes).
  - `handleVerifyDirectUpload()` and `blobUploadHandler.ts` (`onUploadCompleted`) enforce user, context, provider, storeNamespace, pathname, cross-operation substitution, and conflicting-replay checks while preserving legitimate delayed callbacks and idempotent retries for the exact same bound object.
- **Atomic CAS Concurrency (`server/utils/media/registry.ts`):**
  - All `media_assets` state updates use conditional CAS updates (`WHERE id = ? AND updated_at = ? AND ...`) with strictly monotonic `updatedAt` and monotonic verification strength (`MISMATCH > VERIFIED > ERROR/MISSING > UNVERIFIED`) and lifecycle precedence.
- **Provider-Specific Limitations (Honest Disclosure):**
  - `VercelBlobStorageProvider` reports `supportsSha256OnHead: false` and `supportsConditionalWrite: false`: non-image direct/recovered uploads verify provider metadata with `sha256: null` when omitted; DB-backed CAS leases prevent concurrent server writes during normal operation across instances, but an extreme worker stall exceeding `leaseMs` or concurrent writes with `MEDIA_REGISTRY_MODE=disabled` cannot guarantee external exactly-once storage writes (Fan Central DB submission deduplication still holds).
  - Interrupted `admin-direct` uploads with `addRandomSuffix: true` cannot be proven absent by key alone and remain `PENDING_UPLOAD` (`uncertain`) during offline recovery until callback/verification arrives.

---

## 3.3 Upload retries and editor recovery (Phase 3.2C, local)

- Keep the same editor or batch open. A direct upload with a known stored URL resumes verification. After an ambiguous SDK error, the client queries the authenticated, owner-scoped GET /api/admin/media/upload-operation-status with uploadOperationId. A verified result can be attached. A callback-confirmed object still needs verification. A missing row in an available registry permits a new attempt. A placeholder, unavailable registry or failed status lookup is inconclusive. Retry later instead of writing another random-suffix object.
- A signed completion binds the actual object to the reservation. A direct token request while its lease is active returns 409 UPLOAD_OPERATION_IN_PROGRESS. The SDK may hide that HTTP status. Pending standalone recovery preserves pending state on transient inspection errors. A stale server worker checks lease ownership before writing or finalizing. An already dispatched external write cannot be recalled. Expiry, disabled registry mode and providers without conditional writes limit exactly-once guarantees.
- Explicit and automatic IDs share the in-memory tracker. The file fingerprint uses metadata, not content hashing. A reset, expiry or closed tab can end retry continuity. Retrying a failed batch item reuses its uploaded URL and deterministic gallery ID. Reusing the ID with a different URL returns a conflict. Do not retry by creating a new batch if the original queue is still open.
- In the poster studio, review a conflict before choosing refresh or explicit overwrite. A failed refresh preserves the conflict. Successful refresh updates the gig version and preserves edits. Official artwork and Story use separate cached uploads. A retry of social publication cannot prove an external provider did not already publish it.
- Browser regression evidence must include a decoded saved image after reload, editor reopen and public navigation. API-served media bypass IPX. Static images retain IPX. Use isolated SQLite, isolated storage and blocked external services. Never point these write tests at a deployed site.

## 3.4 Phase 4C — read-only admin API (local)

All three GET routes require the same administrator session and send private, no-store. Only registered asset IDs are accepted. Authentication failure returns 401, invalid parameters 400, an absent ID 404 and registry unavailability 503. Disabled mode skips registry SQL. No endpoint initializes, reconciles, uploads, changes content or requests provider inventory.

- `/api/admin/media/assets` accepts optional q (literal display-name substring, max 100 characters), page (1–100000), limit (default 24, max 60), sort (newest, oldest, name), type (all, image, audio, video, document, other), usage (all, indexed, unindexed) and status (all, protected, review, pending, verified). Returns page, limit, hasMore and items. Stable ID tie-break. Indexed counts describe registry rows only. Never label unindexed as unused.
- `/api/admin/media/assets/:id` returns the same projected item, including nullable previewUrl. Restricted records use an ID as display name. Only verified, eligible, currently owned images can have a preview. Status filters describe stored state, not current ownership. No raw registry rows or operational notes.
- `/api/admin/media/assets/:id/usage` runs live application discovery. Counts distinguish verifiedFields, missing (included in verifiedFields), stale and unverified. Locations describe stored fields. Gallery presentations list gallery, band and/or epk together. Other fields do not have a complete presentation mapping. Restricted settings, avatars, fan submissions and voice memos expose only entity type, publication status and restricted flag. Separate binary duplicates remain independent. Discovery is a multi-query observation, not an atomic replacement plan. Never use these results as authorization to replace or delete.

Run the isolated tests in `tests/unit/media-phase4c-library.test.mjs` with the project Node test loader. They use in-memory SQLite, test-only Nitro globals and actual session lookup. They do not boot Nitro.

## 4. Phase 4 Shared-Photo Replacement Readiness (R31-06)

`discoverMediaAssetUsageLocations()` in `server/utils/media/references.ts` independently verifies live content fields against registry rows using the shared authoritative builders, distinguishing:
- `verifiedUsageLocations` (actionable live usage — direct and embedded, with `requiresContextualHandling`, `publicationStatus`, and `parentUpdatedAt` for pre-replacement concurrency revalidation).
- `staleRegistryReferences` (`missing_parent` and `changed_or_cleared_field` — excluded from actionable shared-use counts).
- `missingRegistryReferences` (genuine live usage missing from `media_references`, or missing from `media_assets` entirely when queried by URL — `F311-04`, distinguished via `registryStatus`, `usageState`, and `verificationStatus: 'missing_asset_record'` vs `'missing_registry_reference'`).
- `separateBinaryDuplicateAssetIds` (identical SHA-256 at distinct URLs kept strictly separate).

Remaining Phase 4 prerequisites (separate approval required):
1. Approved desktop and mobile UX mockups showing contextual before/after previews for only here, selected locations and everywhere (`design-approval`).
2. Transactional per-entity replacement writers with pre-replacement revalidation for single, selected, and replace-everywhere scopes (including safe embedded Markdown/HTML/JSON replacement).
3. Optional explicit derivative/lineage tracking if generated studio artwork should later link back to source photos.

## 4E — Shared image replacement (local, supersedes earlier replacement prerequisites)

Authenticated JSON POST /api/admin/media/replacement/preview accepts sourceId and targetId for discovery. Send the pair again with revision, scope (here, selected or everywhere) and occurrence keys for the confirmation token. POST /api/admin/media/replacement/apply requires that selection and token. It recomputes the plan under the current administrator in one transaction, checks versions, updates parents, synchronizes references and checks fresh usage. No physical file is overwritten or removed. Ordinary logical retention rules apply after detachment.

Only eligible verified library images can participate. Supports gallery photos, song covers, gig posters, band member photos, video thumbnails, news covers and exact supported occurrences in news bodies and gig notes. Simple Markdown, quoted HTML, bare URLs and allowlisted JSON properties are supported conservatively. Ambiguous fields block everywhere. Private or inconsistent references can block all scopes. Limit 100 choices and 200,000 characters per embedded field. Previews approximate placement. Check EPK resolution and captions manually. On conflict refresh and preview again. On lost response inspect both files before retrying. No durable operation history or automatic retries.

## 4F.1 — Concurrent editor saves (local)

Existing gallery, band member and video saves require expectedUpdatedAt from the record originally displayed. This includes gallery frame changes, EPK and band-page toggles and video visibility changes. Missing or invalid versions return 400, stale versions return 409. Refresh older admin tabs before editing. New records do not need a version.

After a conflict, review the latest image before saving again. The editor can reapply changed text and other form fields to the latest record or discard the draft. Image changes, EPK resolution and social publication choices are excluded from automatic reapplication. Neither choice saves automatically. Quick actions refresh after conflicts. A stale Mediebibliotek replacement needs a fresh preview.

## 4H.1 — Local reconciliation runner

Use a trusted, disposable, offline workspace on a local disk with exclusive access. It must contain an existing migrated registry.sqlite (DELETE journal mode, no sidecars) and the complete local-public tree under public/media/uploads. Use a canonical absolute path without links. Never use a mapped drive, synced folder, live service or working database. Run from the repository root with Node 24 and a clean environment free of production, database, media and E2E settings. The command does not load .env. It has no remote provider or migration mode.

1. Run the default dry-run against a prepared rehearsal copy.

    pnpm media:reconcile --provider local --workspace "C:\Rehearsals\Gunget"

2. Review the JSON summary and retain it with a private record of the reviewed workspace. Exit 1 means stop. Investigate missing files, pending uploads, ambiguous ownership, drift, incomplete scope and unexpected counts. An empty inventory is blocked. No confirmation is issued for a blocked scan. The report omits paths, credentials, raw errors and item details. Counts alone cannot establish that the copy includes all current content.
3. Only after explicit authorization for that rehearsal, substitute the reviewed confirmation below. This digest identifies the inputs and does not grant authorization.

    pnpm media:reconcile --provider local --workspace "C:\Rehearsals\Gunget" --initialize --confirm REVIEWED_DIGEST

4. Initialization rechecks the workspace, database bytes, inventory and counts. Changed inputs require fresh review. Registry changes and the automatic second pass share a transaction. The repeat must report zero writes and pass consistency checks before commit. No physical media writes or deletions are requested. After an interrupted run inspect a new dry-run before retrying. Filesystem scans cannot lock out concurrent writers. Keep the workspace offline throughout.

The live catalogue may contain new songs, images or edits since earlier reviews. A future authorized production procedure must compare current database references with a fresh complete inventory for each owned store, preserve new content, and repeat review after any intervening changes. No local confirmation applies to production. Never use a previous release file list as a media inventory.

## 4H.2 and 4H.3 — Recovery and packaging boundaries

The accepted December 13 recovery is historical. Preserve both archives, including the fallback with the .agents metadata mismatch. Before live changes require a fresh coordinated encrypted database and media snapshot, isolated restore, independently held key and off-site checks. Verify changed songs, audio, artwork and gallery entries and recheck intervening writes. The local runner cannot authorize or perform remote reconciliation.

For the 4H.3 candidate, use only the reviewed Build rows and verify every SHA-256 and the exact file set. Do not copy the checkout, .env, local databases, public test covers, Playwright sessions, generated directories or verification fixtures. Retain all migration SQL, snapshots and journal together. Run maintenance and verification only from the full reviewed source. The build ZIP omits scripts and tests. Confirm existing public uploads and fan images are approved before publication.

A Windows Vercel preset build exercises packaging only. Rebuild on the intended Linux runtime with a supported Node patch, frozen pnpm dependencies and normal lifecycle. Verify dynamic native libSQL loading, Sharp ESM, fonts, cold starts, IPX, callbacks and cron authorization. Reject local database URLs, ALLOW_LOCAL_DB_IN_PROD and all E2E settings in release environments. Check scoped credentials, store identity and registry mode independently. No production authorization is implied.

## 4H.19–4H.20 — Deployed Media Library, Protected Historical Review & Maintenance

Production (`https://www.sjundegunget.se/`, commit `bf71311`, migration `0002` applied) runs the active media registry with 41 registered Vercel Blob assets, 30 live references across 29 referenced objects, 12 protected unmatched historical objects (9 images, 3 MP3 recordings), and one hash-checked display-only WebP news cover (`MISMATCH` / `REQUIRES_REVIEW`). Four relative `/...` references resolve to bundled files under `public/` and remain intentionally outside Blob registration.

### Guarded Single-File Historical Removal (`POST /api/admin/media/archive`)
- Available only in `VERCEL_ENV === 'production'` pinned to the production Turso hostname, with equal administrator authentication (`requireAdminAuth`), `Sec-Fetch-Site: same-origin`, `application/json`, and `Cache-Control: private, no-store`.
- Restricted strictly to verified, owned `vercel-blob` historical imports (`protectionReason = 'Historical object pending manual review'`, `isProtected = 1`, `lifecycleStatus = 'PROTECTED'`, `verificationStatus = 'VERIFIED'`, `uploadOperationId IS NULL`, `adminNote IS NULL`, zero indexed references, non-restricted).
- Runs a two-step actor-bound, 2-minute expiring HMAC confirmation (`check` -> `remove` with explicit `RADERA` input), constant-time token comparison, full-body SHA-256 verification before entering the write transaction, fresh application-wide + non-registry reference checks inside the SQLite write transaction, `tx.delete(mediaAssets)` before `del(url, { token, ifMatch: etag, abortSignal: AbortSignal.timeout(8000) })`, and rollback on provider error.
- **Uncertain outcome / split-brain recovery:** Because Vercel Blob deletion and Turso SQLite commits cannot share a distributed transaction, a timeout or Turso commit failure immediately after a remote Blob `del()` could leave an orphaned `media_assets` row while the physical Blob is already gone. Never retry blindly: reload `/admin/media`, inspect the Blob with read-only `head()` and dry-run reconciliation, confirm `404` in Blob and `0` rows in `media_references`, and only then remove the single orphaned `media_assets` row under separate explicit authorization.

### Ongoing Maintenance Procedures
- **Routine backups:** Keep encrypted local + Google Drive backups current via `/backup` before any bulk or destructive administrative work. Never restore a pre-`0002` snapshot over live post-`0002` data.
- **No automated cleanup:** Keep physical deletion strictly manual and per-file. Do not add cron garbage collection or batch deletion without separate design and safety approval.
- **Periodic read-only drift checks:** If new media anomalies appear, run a read-only reconciliation dry-run against an isolated restore or authorized read-only production inspection before proposing any corrective write.

### Reusable CMS Media Library Picker, Duplicate Detection & Friendly Display Names
- `GET /api/admin/media/assets?type=image&status=selectable` enforces SQL-level eligibility filtering (`MANAGED_STORAGE`, `isProtected = 0`, non-restricted, `VERIFIED`, active/unreferenced lifecycle, allowed image MIME types) backed by `present()` ownership verification so protected historical files, `MISMATCH` files (including the historical WebP), pending uploads, and restricted assets cannot be selected or cause sparse pagination.
- `app/components/admin/MediaLibraryPickerModal.vue` provides searchable thumbnails, full-size previews (`AdminLibraryPreview`), live usage lookup, and `"Använd denna bild"` across Songs, Cover Studio, News, Gallery, Band Members, and Admin Gig Poster Studio (`v-if="adminUser"`) without duplicating files or writing to the database before form save. Admin profile/account avatars (`/admin/profile`, `/admin/admins`) intentionally do not use the picker so public images are never tagged with `entity_type = 'admin'` references that would restrict them across the media library and replacement workflows.
- **Duplicate Upload Detection (`GET /api/admin/media/duplicates?sha256=...`):** Before uploading an image in `useAdminUpload` (and on local file selection in `news.vue`), the browser computes SHA-256 locally via Web Crypto and queries verified, owned, non-protected, non-restricted library images matching that digest (including live usage verification to exclude any unindexed restricted usage). When a match exists, `AdminDuplicateImageModal.vue` shows preview, display name, and live usage with `"Använd befintlig bild"` (zero upload), `"Ladda upp ändå"` (preserves intentional duplicates), and `"Avbryt"`. Admin avatar uploads (`profile.vue`, `admins.vue`) pass `checkDuplicates: false`.
- **Friendly Display Names (`PATCH /api/admin/media/assets/:id`):** Stores an optional single-line `[DISPLAY_NAME]<name>` prefix in `media_assets.admin_note` (zero schema migration), preserving `[UPLOAD_OP_META]{...}`, human notes, `original_filename`, `object_key`, `canonical_url`, and physical storage objects untouched. Supports Swedish characters (`Å`/`Ä`/`Ö`) in SQL search (matching both display name and original filename) and sorting (`Namn A–Ö`), and allows reverting to the original filename by passing `displayName: null` or `""`. Restricted and protected historical assets cannot be renamed.
