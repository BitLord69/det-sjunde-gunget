import { and, eq, inArray, sql } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import type { db as defaultDb } from '../../db/client'
import { mediaAssets, mediaReferences } from '../../db/schema'
import { computeNextUpdatedAt } from '../optimisticConcurrency'
import { resolveMediaIdentity, type MediaClassification } from './resolver'

export type MediaLifecycleStatus =
  | 'PENDING_UPLOAD'
  | 'UPLOADED_UNVERIFIED'
  | 'PENDING_ATTACHMENT'
  | 'ACTIVE'
  | 'UNREFERENCED'
  | 'RETENTION_ELIGIBLE'
  | 'PROTECTED'
  | 'REQUIRES_REVIEW'

export type MediaVerificationStatus = 'UNVERIFIED' | 'VERIFIED' | 'MISMATCH' | 'MISSING' | 'ERROR'

export type MediaReferenceKind = 'direct' | 'embedded' | 'draft' | 'unpublished'

export type MediaEntityType =
  | 'song'
  | 'gig'
  | 'news_post'
  | 'band_member'
  | 'gallery_item'
  | 'epk_document'
  | 'voice_memo'
  | 'fan_submission'
  | 'site_setting'
  | 'video'
  | 'admin'

export type MediaRegistryMode = 'auto' | 'disabled' | 'required'

export type MediaRegistryAvailabilityStatus = 'ready' | 'unmigrated' | 'disabled'

export interface MediaRegistryAvailability {
  status: MediaRegistryAvailabilityStatus
  available: boolean
  mode: MediaRegistryMode
  reason?: string
}

export class MediaRegistryStateError extends Error {
  readonly code: 'MEDIA_REGISTRY_PARTIAL_SCHEMA' | 'MEDIA_REGISTRY_UNMIGRATED'
  readonly statusCode = 500

  constructor(
    code: 'MEDIA_REGISTRY_PARTIAL_SCHEMA' | 'MEDIA_REGISTRY_UNMIGRATED',
    message: string,
  ) {
    super(message)
    this.name = 'MediaRegistryStateError'
    this.code = code
  }
}

export class MediaRegistryConfigError extends Error {
  readonly code: 'MEDIA_REGISTRY_INVALID_CONFIG' | 'MEDIA_REGISTRY_CONFLICTING_CONFIG'
  readonly statusCode = 500

  constructor(
    code: 'MEDIA_REGISTRY_INVALID_CONFIG' | 'MEDIA_REGISTRY_CONFLICTING_CONFIG',
    message: string,
  ) {
    super(message)
    this.name = 'MediaRegistryConfigError'
    this.code = code
  }
}

export class MediaRegistryConcurrencyError extends Error {
  readonly code = 'MEDIA_REGISTRY_CONCURRENCY_CONFLICT'
  readonly statusCode = 409

  constructor(message = 'Concurrent modification conflict while updating media registry.') {
    super(message)
    this.name = 'MediaRegistryConcurrencyError'
  }
}

export class MediaUploadOperationConflictError extends Error {
  readonly code = 'UPLOAD_OPERATION_CONFLICT'
  readonly statusCode = 409

  constructor(message = 'Upload operation ID is already bound to a different media object or context.') {
    super(message)
    this.name = 'MediaUploadOperationConflictError'
  }
}

const MAX_CAS_RETRIES = 8
export const PENDING_UPLOAD_KEY_PREFIX = 'pending-op/'

/**
 * Canonical prefix distinguishing automatic ownership-ambiguity protection from
 * administrator-applied manual protection without requiring a schema migration (R31-04).
 */
export const AUTO_OWNERSHIP_PROTECTION_PREFIX = '[AUTO_OWNERSHIP_PROTECTION] '

export function isAutomaticOwnershipProtection(asset: {
  isProtected: boolean | number
  protectionReason?: string | null
}): boolean {
  return Boolean(
    asset.isProtected
    && typeof asset.protectionReason === 'string'
    && asset.protectionReason.startsWith(AUTO_OWNERSHIP_PROTECTION_PREFIX),
  )
}

export function isManualAdminProtection(asset: {
  isProtected: boolean | number
  protectionReason?: string | null
}): boolean {
  return Boolean(asset.isProtected) && !isAutomaticOwnershipProtection(asset)
}

export interface RegistryWriteCounts {
  assetsInserted: number
  assetsUpdated: number
  assetsUnchanged: number
  referencesInserted: number
  referencesUpdated: number
  referencesDeleted: number
  referencesUnchanged: number
  totalMutatingStatements: number
}

export function createEmptyWriteCounts(): RegistryWriteCounts {
  return {
    assetsInserted: 0,
    assetsUpdated: 0,
    assetsUnchanged: 0,
    referencesInserted: 0,
    referencesUpdated: 0,
    referencesDeleted: 0,
    referencesUnchanged: 0,
    totalMutatingStatements: 0,
  }
}

export function mergeWriteCounts(target: RegistryWriteCounts, delta: RegistryWriteCounts): RegistryWriteCounts {
  target.assetsInserted += delta.assetsInserted
  target.assetsUpdated += delta.assetsUpdated
  target.assetsUnchanged += delta.assetsUnchanged
  target.referencesInserted += delta.referencesInserted
  target.referencesUpdated += delta.referencesUpdated
  target.referencesDeleted += delta.referencesDeleted
  target.referencesUnchanged += delta.referencesUnchanged
  target.totalMutatingStatements += delta.totalMutatingStatements
  return target
}

export const DEFAULT_RETENTION_DAYS = 30
export const MS_PER_DAY = 24 * 60 * 60 * 1000

export type ClockFn = () => Date
const defaultClock: ClockFn = () => new Date()

export type DrizzleExecutor = Pick<typeof defaultDb, 'select' | 'insert' | 'update' | 'delete' | 'run' | 'all'>

const REQUIRED_MEDIA_ASSETS_COLUMNS = [
  'id',
  'storage_provider',
  'store_namespace',
  'object_key',
  'canonical_url',
  'classification',
  'original_filename',
  'content_type',
  'detected_media_type',
  'size_bytes',
  'sha256',
  'width',
  'height',
  'duration_seconds',
  'lifecycle_status',
  'verification_status',
  'is_protected',
  'protection_reason',
  'upload_operation_id',
  'last_verified_at',
  'unreferenced_since',
  'retention_eligible_at',
  'admin_note',
  'created_at',
  'updated_at',
] as const

const REQUIRED_MEDIA_REFERENCES_COLUMNS = [
  'id',
  'media_asset_id',
  'entity_type',
  'entity_id',
  'field_name',
  'locale',
  'reference_kind',
  'created_at',
  'updated_at',
] as const

const REQUIRED_MEDIA_ASSETS_UNIQUE_INDEXES: ReadonlyArray<{ name: string; columns: readonly string[] }> = [
  { name: 'media_assets_identity_unique', columns: ['storage_provider', 'store_namespace', 'object_key'] },
  { name: 'media_assets_upload_op_unique', columns: ['upload_operation_id'] },
]

const REQUIRED_MEDIA_REFERENCES_UNIQUE_INDEXES: ReadonlyArray<{ name: string; columns: readonly string[] }> = [
  {
    name: 'media_references_unique',
    columns: ['media_asset_id', 'entity_type', 'entity_id', 'field_name', 'locale'],
  },
]

const VALID_MODE_ALIASES: Record<string, MediaRegistryMode> = {
  auto: 'auto',
  disabled: 'disabled',
  off: 'disabled',
  required: 'required',
  enabled: 'required',
  strict: 'required',
}

const VALID_LEGACY_ENABLED_ALIASES: Record<string, boolean> = {
  true: true,
  '1': true,
  on: true,
  false: false,
  '0': false,
  off: false,
}

/**
 * Resolves and strictly validates the runtime activation mode for the media registry (R31-08).
 *
 * Supported `MEDIA_REGISTRY_MODE` values:
 * - `auto` (default when unset): pre-migration compatible
 * - `disabled` (alias: `off`): explicit rollback/kill-switch
 * - `required` (aliases: `enabled`, `strict`): strict post-migration mode
 *
 * Legacy compatibility `MEDIA_REGISTRY_ENABLED` values:
 * - `true` | `1` | `on` (compatible with `auto` / `required`)
 * - `false` | `0` | `off` (maps to `disabled` when `MEDIA_REGISTRY_MODE` is unset)
 *
 * Rejects any unrecognized explicitly supplied value (`MEDIA_REGISTRY_INVALID_CONFIG`)
 * and rejects contradictory combinations (`MEDIA_REGISTRY_CONFLICTING_CONFIG`).
 */
export function resolveMediaRegistryMode(env: NodeJS.ProcessEnv = process.env): MediaRegistryMode {
  const rawMode = env.MEDIA_REGISTRY_MODE?.trim()
  const rawEnabled = env.MEDIA_REGISTRY_ENABLED?.trim()

  let parsedMode: MediaRegistryMode | null = null
  if (rawMode !== undefined && rawMode !== '') {
    const mapped = VALID_MODE_ALIASES[rawMode.toLowerCase()]
    if (!mapped) {
      throw new MediaRegistryConfigError(
        'MEDIA_REGISTRY_INVALID_CONFIG',
        `Invalid MEDIA_REGISTRY_MODE="${rawMode}". Supported values: auto, disabled (off), required (enabled, strict).`,
      )
    }
    parsedMode = mapped
  }

  let parsedEnabled: boolean | null = null
  if (rawEnabled !== undefined && rawEnabled !== '') {
    const mapped = VALID_LEGACY_ENABLED_ALIASES[rawEnabled.toLowerCase()]
    if (mapped === undefined) {
      throw new MediaRegistryConfigError(
        'MEDIA_REGISTRY_INVALID_CONFIG',
        `Invalid MEDIA_REGISTRY_ENABLED="${rawEnabled}". Supported legacy values: true/1/on or false/0/off.`,
      )
    }
    parsedEnabled = mapped
  }

  // Detect contradictory configuration between MEDIA_REGISTRY_MODE and MEDIA_REGISTRY_ENABLED
  if (parsedMode !== null && parsedEnabled !== null) {
    if (parsedMode === 'disabled' && parsedEnabled === true) {
      throw new MediaRegistryConfigError(
        'MEDIA_REGISTRY_CONFLICTING_CONFIG',
        `Conflicting media registry configuration: MEDIA_REGISTRY_MODE="${rawMode}" contradicts MEDIA_REGISTRY_ENABLED="${rawEnabled}".`,
      )
    }
    if (parsedMode !== 'disabled' && parsedEnabled === false) {
      throw new MediaRegistryConfigError(
        'MEDIA_REGISTRY_CONFLICTING_CONFIG',
        `Conflicting media registry configuration: MEDIA_REGISTRY_MODE="${rawMode}" contradicts MEDIA_REGISTRY_ENABLED="${rawEnabled}".`,
      )
    }
  }

  if (parsedMode !== null) {
    return parsedMode
  }
  if (parsedEnabled === false) {
    return 'disabled'
  }
  return 'auto'
}

function escapeSqlSingleQuoted(value: string): string {
  return value.replace(/'/g, "''")
}

async function verifyTableUniqueIndexes(
  executor: DrizzleExecutor,
  tableName: 'media_assets' | 'media_references',
  requiredIndexes: ReadonlyArray<{ name: string; columns: readonly string[] }>,
): Promise<string[]> {
  const issues: string[] = []
  const indexList = await executor.all<{ name: string; unique: number; partial?: number }>(
    sql.raw(`PRAGMA index_list('${tableName}')`),
  )
  const uniqueColumnSets: string[][] = []
  for (const idx of indexList) {
    // F311-05: Mandatory uniqueness requires a FULL-TABLE unique index (partial === 0)
    if (Number(idx.unique) !== 1 || Number(idx.partial ?? 0) !== 0) continue
    const idxInfo = await executor.all<{ seqno: number; name: string }>(
      sql.raw(`PRAGMA index_info('${escapeSqlSingleQuoted(String(idx.name))}')`),
    )
    const cols = idxInfo
      .slice()
      .sort((a, b) => Number(a.seqno) - Number(b.seqno))
      .map((c) => String(c.name))
    uniqueColumnSets.push(cols)
  }

  for (const req of requiredIndexes) {
    const reqSet = new Set(req.columns)
    const matched = uniqueColumnSets.some(
      (cols) => cols.length === req.columns.length && cols.every((c) => reqSet.has(c)),
    )
    if (!matched) {
      issues.push(`${tableName} missing required full-table UNIQUE index on (${req.columns.join(', ')}) [expected ${req.name}]`)
    }
  }
  return issues
}

/**
 * Validates the complete material media registry schema contract (R31-05):
 * - Both tables exist
 * - All 25 media_assets columns and 9 media_references columns exist
 * - Critical UNIQUE indexes exist with exact uniqueness & column coverage
 * - Foreign-key constraint media_references.media_asset_id -> media_assets.id (ON DELETE CASCADE) exists
 *
 * Intended for initialization, reconciliation, readiness, and deployment verification
 * boundaries (avoiding expensive repeated PRAGMA introspection on ordinary CMS saves).
 */
export async function validateMediaRegistrySchema(
  executor: DrizzleExecutor,
  env: NodeJS.ProcessEnv = process.env,
): Promise<MediaRegistryAvailability> {
  return await checkMediaRegistryAvailability(executor, env, { fullSchemaCheck: true })
}

/**
 * Inspects schema availability with strict error discrimination:
 * - Invalid / contradictory config -> ALWAYS throws `MediaRegistryConfigError`.
 * - Deliberately disabled -> `{ status: 'disabled', available: false }` (zero DB queries).
 * - Genuinely unmigrated (0 of 2 tables) -> `{ status: 'unmigrated', available: false }` in `auto` mode,
 *   or throws `MediaRegistryStateError('MEDIA_REGISTRY_UNMIGRATED')` in `required` mode.
 * - Partial / inconsistent schema (1 of 2 tables, or missing columns/unique indexes/FK when
 *   `fullSchemaCheck: true`) -> ALWAYS throws `MediaRegistryStateError('MEDIA_REGISTRY_PARTIAL_SCHEMA')`.
 * - Unexpected DB/transaction failure -> ALWAYS propagates (never swallowed as "unavailable").
 *
 * Runtime performance:
 * - Ordinary CMS saves use the lightweight check (`fullSchemaCheck: false`, single `sqlite_master` query).
 * - Initialization, reconciliation, and readiness checks pass `fullSchemaCheck: true` to verify the
 *   complete material schema contract (columns, unique indexes, and foreign-key constraint).
 */
export async function checkMediaRegistryAvailability(
  executor: DrizzleExecutor,
  env: NodeJS.ProcessEnv = process.env,
  options: { fullSchemaCheck?: boolean } = {},
): Promise<MediaRegistryAvailability> {
  const mode = resolveMediaRegistryMode(env)
  if (mode === 'disabled') {
    return {
      status: 'disabled',
      available: false,
      mode,
      reason: 'Media registry runtime synchronization is explicitly disabled by configuration',
    }
  }

  const tableRows = await executor.all<{ name: string }>(
    sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('media_assets', 'media_references')`,
  )
  const existingTables = new Set(tableRows.map((row) => String(row.name)))
  const hasAssets = existingTables.has('media_assets')
  const hasReferences = existingTables.has('media_references')

  if (!hasAssets && !hasReferences) {
    if (mode === 'required') {
      throw new MediaRegistryStateError(
        'MEDIA_REGISTRY_UNMIGRATED',
        'Media registry is required by configuration, but media_assets and media_references tables do not exist.',
      )
    }
    return {
      status: 'unmigrated',
      available: false,
      mode,
      reason: 'Phase 3 media registry tables have not been migrated yet',
    }
  }

  if (!hasAssets || !hasReferences) {
    const missing = !hasAssets ? 'media_assets' : 'media_references'
    const present = hasAssets ? 'media_assets' : 'media_references'
    throw new MediaRegistryStateError(
      'MEDIA_REGISTRY_PARTIAL_SCHEMA',
      `Partial/inconsistent media registry schema: table "${present}" exists but "${missing}" is missing.`,
    )
  }

  if (options.fullSchemaCheck) {
    const issues: string[] = []

    const assetColRows = await executor.all<{ name: string }>(sql`PRAGMA table_info('media_assets')`)
    const refColRows = await executor.all<{ name: string }>(sql`PRAGMA table_info('media_references')`)
    const assetCols = new Set(assetColRows.map((c) => String(c.name)))
    const refCols = new Set(refColRows.map((c) => String(c.name)))

    const missingAssetCols = REQUIRED_MEDIA_ASSETS_COLUMNS.filter((col) => !assetCols.has(col))
    const missingRefCols = REQUIRED_MEDIA_REFERENCES_COLUMNS.filter((col) => !refCols.has(col))
    if (missingAssetCols.length > 0) {
      issues.push(`media_assets missing columns: ${missingAssetCols.join(', ')}`)
    }
    if (missingRefCols.length > 0) {
      issues.push(`media_references missing columns: ${missingRefCols.join(', ')}`)
    }

    issues.push(
      ...(await verifyTableUniqueIndexes(executor, 'media_assets', REQUIRED_MEDIA_ASSETS_UNIQUE_INDEXES)),
      ...(await verifyTableUniqueIndexes(executor, 'media_references', REQUIRED_MEDIA_REFERENCES_UNIQUE_INDEXES)),
    )

    const fkRows = await executor.all<{
      table: string
      from: string
      to: string
      on_delete: string
    }>(sql`PRAGMA foreign_key_list('media_references')`)
    const hasCascadeAssetFk = fkRows.some(
      (fk) =>
        String(fk.table) === 'media_assets'
        && String(fk.from) === 'media_asset_id'
        && String(fk.to) === 'id'
        && String(fk.on_delete).toUpperCase() === 'CASCADE',
    )
    if (!hasCascadeAssetFk) {
      issues.push('media_references missing required FOREIGN KEY (media_asset_id) REFERENCES media_assets(id) ON DELETE CASCADE')
    }

    if (issues.length > 0) {
      throw new MediaRegistryStateError(
        'MEDIA_REGISTRY_PARTIAL_SCHEMA',
        `Incomplete/inconsistent media registry schema (${issues.join('; ')}).`,
      )
    }
  }

  return {
    status: 'ready',
    available: true,
    mode,
  }
}

/**
 * Boolean convenience wrapper around `checkMediaRegistryAvailability`.
 * Returns `false` ONLY for genuinely unmigrated (in `auto` mode) or explicitly disabled operation.
 * Propagates partial-schema errors and unexpected database/transaction failures.
 */
export async function isMediaRegistryAvailable(
  executor: DrizzleExecutor,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const result = await checkMediaRegistryAvailability(executor, env)
  return result.available
}

/**
 * Computes the UTC retention eligibility timestamp (unreferencedSince + retentionDays).
 * Always operates in UTC epoch milliseconds so DST transitions never corrupt retention math.
 */
export function computeRetentionEligibleAt(
  unreferencedSince: Date,
  retentionDays = DEFAULT_RETENTION_DAYS,
): Date {
  return new Date(unreferencedSince.getTime() + retentionDays * MS_PER_DAY)
}

/**
 * Formats a UTC Date for Swedish administrative display in Europe/Stockholm timezone
 * (handling CET/CEST daylight-saving transitions accurately).
 */
export function formatAdminRetentionDateStockholm(date: Date): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Stockholm',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

export interface RetentionEvaluation {
  eligibleForManualReview: boolean
  daysRemaining: number
  effectiveStatus: MediaLifecycleStatus
  reason: string
}

/**
 * Pure on-demand evaluator for retention eligibility.
 * IMPORTANT: "eligibleForManualReview: true" NEVER triggers automatic or permanent deletion.
 */
export function evaluateRetentionEligibility(
  asset: {
    lifecycleStatus: string
    classification: string
    verificationStatus: string
    isProtected: boolean | number
    unreferencedSince: Date | number | null
    retentionEligibleAt: Date | number | null
  },
  activeReferenceCount: number,
  now: Date = new Date(),
): RetentionEvaluation {
  if (asset.isProtected) {
    return {
      eligibleForManualReview: false,
      daysRemaining: 0,
      effectiveStatus: 'PROTECTED',
      reason: 'Asset is deliberately protected from cleanup',
    }
  }

  if (asset.classification !== 'MANAGED_STORAGE') {
    return {
      eligibleForManualReview: false,
      daysRemaining: 0,
      effectiveStatus:
        asset.classification === 'UNKNOWN_REQUIRES_REVIEW' || asset.classification === 'EXTERNAL_PROVIDER'
          ? 'REQUIRES_REVIEW'
          : 'ACTIVE',
      reason: `Non-managed classification (${asset.classification}) is excluded from cleanup`,
    }
  }

  if (activeReferenceCount > 0) {
    return {
      eligibleForManualReview: false,
      daysRemaining: 0,
      effectiveStatus: 'ACTIVE',
      reason: `Referenced by ${activeReferenceCount} active application record(s)`,
    }
  }

  if (
    asset.lifecycleStatus === 'PENDING_UPLOAD'
    || asset.lifecycleStatus === 'UPLOADED_UNVERIFIED'
    || asset.lifecycleStatus === 'PENDING_ATTACHMENT'
    || asset.lifecycleStatus === 'REQUIRES_REVIEW'
  ) {
    return {
      eligibleForManualReview: false,
      daysRemaining: 0,
      effectiveStatus: asset.lifecycleStatus as MediaLifecycleStatus,
      reason: `Status ${asset.lifecycleStatus} requires verification or review before retention`,
    }
  }

  const eligibleMs =
    asset.retentionEligibleAt instanceof Date
      ? asset.retentionEligibleAt.getTime()
      : typeof asset.retentionEligibleAt === 'number'
        ? asset.retentionEligibleAt
        : null

  if (eligibleMs === null) {
    return {
      eligibleForManualReview: false,
      daysRemaining: DEFAULT_RETENTION_DAYS,
      effectiveStatus: 'REQUIRES_REVIEW',
      reason: 'Missing retention eligibility timestamp; flagged for review',
    }
  }

  const nowMs = now.getTime()
  if (nowMs >= eligibleMs) {
    return {
      eligibleForManualReview: true,
      daysRemaining: 0,
      effectiveStatus: 'RETENTION_ELIGIBLE',
      reason: 'Retention threshold reached; eligible for manual review only (never auto-deleted)',
    }
  }

  const remainingMs = eligibleMs - nowMs
  const daysRemaining = Math.ceil(remainingMs / MS_PER_DAY)
  return {
    eligibleForManualReview: false,
    daysRemaining,
    effectiveStatus: 'UNREFERENCED',
    reason: `Within retention window (${daysRemaining} day(s) remaining)`,
  }
}

export interface RegisterUploadedAssetInput {
  url: string
  storageProvider?: string
  storeNamespace?: string
  objectKey?: string
  originalFilename?: string | null
  contentType?: string | null
  detectedMediaType?: string | null
  sizeBytes?: number | null
  sha256?: string | null
  width?: number | null
  height?: number | null
  durationSeconds?: number | null
  verificationStatus?: MediaVerificationStatus
  lifecycleStatus?: MediaLifecycleStatus
  uploadOperationId?: string | null
  adminNote?: string | null
  /**
   * Deliberate opt-in to transition an existing UNKNOWN_REQUIRES_REVIEW asset back to
   * MANAGED_STORAGE when ownership configuration is restored (R31-04).
   * Manual administrator protection is NEVER silently removed.
   */
  allowOwnershipRestoration?: boolean
  /**
   * Optional test-only hook invoked right before executing the atomic conditional UPDATE,
   * enabling deterministic concurrency interleaving tests.
   */
  beforeUpdate?: (attempt: number) => Promise<void>
  env?: NodeJS.ProcessEnv
}

export interface RegisterMediaAssetResult {
  id: string
  classification: MediaClassification
  created: boolean
  updated: boolean
  action: 'inserted' | 'updated' | 'unchanged'
}

function datesEqual(a: Date | null | undefined, b: Date | null | undefined): boolean {
  const aMs = a instanceof Date ? a.getTime() : null
  const bMs = b instanceof Date ? b.getTime() : null
  return aMs === bMs
}

function isUniqueConstraintError(err: unknown): boolean {
  const visited = new Set<unknown>()
  let current: unknown = err
  while (current && typeof current === 'object' && !visited.has(current)) {
    visited.add(current)
    const obj = current as { code?: unknown; message?: unknown; cause?: unknown }
    const code = typeof obj.code === 'string' ? obj.code : ''
    const message = typeof obj.message === 'string' ? obj.message : ''
    if (
      code === 'SQLITE_CONSTRAINT_UNIQUE'
      || code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
      || /UNIQUE constraint failed/i.test(message)
      || /SQLITE_CONSTRAINT_UNIQUE/i.test(message)
    ) {
      return true
    }
    current = obj.cause
  }
  return false
}

const VERIFICATION_STRENGTH_RANK: Record<MediaVerificationStatus, number> = {
  UNVERIFIED: 0,
  ERROR: 1,
  MISSING: 1,
  VERIFIED: 2,
  MISMATCH: 3,
}

function getVerificationRank(status: string): number {
  return VERIFICATION_STRENGTH_RANK[status as MediaVerificationStatus] ?? 0
}

function mergeVerificationStatus(
  existingStatus: string,
  incoming?: MediaVerificationStatus,
): MediaVerificationStatus {
  if (!incoming) return existingStatus as MediaVerificationStatus
  const existingRank = getVerificationRank(existingStatus)
  const incomingRank = getVerificationRank(incoming)
  // Monotonic verification strength: never downgrade a stronger verification result
  // (e.g. MISMATCH > VERIFIED > ERROR/MISSING > UNVERIFIED) from a delayed or weaker update.
  if (incomingRank < existingRank) {
    return existingStatus as MediaVerificationStatus
  }
  return incoming
}

function mergeLifecycleStatus(
  existingLifecycle: string,
  nextVerification: MediaVerificationStatus,
  incomingLifecycle?: MediaLifecycleStatus,
  isManuallyProtected = false,
): MediaLifecycleStatus {
  // Manual admin protection always dominates
  if (isManuallyProtected || existingLifecycle === 'PROTECTED') {
    return 'PROTECTED'
  }
  // Confirmed integrity mismatch must ALWAYS stay in REQUIRES_REVIEW (never ACTIVE / PENDING_ATTACHMENT)
  if (nextVerification === 'MISMATCH') {
    return 'REQUIRES_REVIEW'
  }
  // Never downgrade ACTIVE, REQUIRES_REVIEW, UNREFERENCED, or RETENTION_ELIGIBLE via registration callbacks
  if (
    existingLifecycle === 'ACTIVE'
    || existingLifecycle === 'REQUIRES_REVIEW'
    || existingLifecycle === 'UNREFERENCED'
    || existingLifecycle === 'RETENTION_ELIGIBLE'
  ) {
    return existingLifecycle as MediaLifecycleStatus
  }
  // Never downgrade PENDING_ATTACHMENT back to UPLOADED_UNVERIFIED or PENDING_UPLOAD
  if (existingLifecycle === 'PENDING_ATTACHMENT') {
    if (incomingLifecycle === 'REQUIRES_REVIEW') {
      return 'REQUIRES_REVIEW'
    }
    return 'PENDING_ATTACHMENT'
  }
  if (
    (existingLifecycle === 'UPLOADED_UNVERIFIED' || existingLifecycle === 'PENDING_UPLOAD')
    && nextVerification === 'VERIFIED'
    && incomingLifecycle === 'PENDING_ATTACHMENT'
  ) {
    return 'PENDING_ATTACHMENT'
  }
  if (
    (existingLifecycle === 'UPLOADED_UNVERIFIED' || existingLifecycle === 'PENDING_UPLOAD')
    && incomingLifecycle === 'REQUIRES_REVIEW'
  ) {
    return 'REQUIRES_REVIEW'
  }
  if (existingLifecycle === 'PENDING_UPLOAD' && incomingLifecycle === 'UPLOADED_UNVERIFIED') {
    return 'UPLOADED_UNVERIFIED'
  }
  return existingLifecycle as MediaLifecycleStatus
}

function mergeContentType(
  existingContentType: string,
  incomingContentType: string | null | undefined,
  existingIsVerified: boolean,
  incomingIsVerified: boolean,
): string {
  const incoming = incomingContentType?.trim() || ''
  if (!incoming) return existingContentType
  // Never overwrite a specific content type with generic application/octet-stream
  if (incoming === 'application/octet-stream' && existingContentType !== 'application/octet-stream') {
    return existingContentType
  }
  // Never let an unverified callback overwrite verified content type
  if (existingIsVerified && !incomingIsVerified && existingContentType !== 'application/octet-stream') {
    return existingContentType
  }
  return incoming
}

async function applyIdempotentAssetUpdate(
  executor: DrizzleExecutor,
  initialExisting: typeof mediaAssets.$inferSelect,
  resolved: {
    storageProvider: string
    storeNamespace: string
    objectKey: string
    canonicalUrl: string
    classification: MediaClassification
    requiresManualReview: boolean
    reason?: string
  },
  input: RegisterUploadedAssetInput,
  clock: ClockFn,
): Promise<RegisterMediaAssetResult> {
  let current = initialExisting

  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
    const now = clock()
    const isPromotingPendingPlaceholder =
      current.lifecycleStatus === 'PENDING_UPLOAD'
      && current.objectKey.startsWith(PENDING_UPLOAD_KEY_PREFIX)
      && !resolved.objectKey.startsWith(PENDING_UPLOAD_KEY_PREFIX)

    // Guard against unsafe reuse of uploadOperationId across different finalized objects
    if (
      input.uploadOperationId
      && current.uploadOperationId === input.uploadOperationId
      && !isPromotingPendingPlaceholder
      && !current.objectKey.startsWith(PENDING_UPLOAD_KEY_PREFIX)
      && (current.objectKey !== resolved.objectKey || current.storeNamespace !== resolved.storeNamespace)
    ) {
      throw new MediaUploadOperationConflictError(
        `Upload operation "${input.uploadOperationId}" is already bound to "${current.objectKey}" and cannot be reused for "${resolved.objectKey}".`,
      )
    }

    // Protect BOTH VERIFIED and MISMATCH results (which carry inspected Sharp metadata)
    // from being overwritten by a delayed, less-authoritative UNVERIFIED/ERROR/MISSING callback.
    const existingIsVerified = current.verificationStatus === 'VERIFIED' || current.verificationStatus === 'MISMATCH'
    const incomingIsVerified = input.verificationStatus === 'VERIFIED' || input.verificationStatus === 'MISMATCH'
    const preserveVerifiedMetadata = existingIsVerified && !incomingIsVerified

    const nextVerification = mergeVerificationStatus(current.verificationStatus, input.verificationStatus)
    let nextLifecycle = mergeLifecycleStatus(
      current.lifecycleStatus,
      nextVerification,
      input.lifecycleStatus,
      isManualAdminProtection(current),
    )
    let nextClassification = isPromotingPendingPlaceholder
      ? resolved.classification
      : (current.classification as MediaClassification)
    let nextStorageProvider = isPromotingPendingPlaceholder
      ? (input.storageProvider || resolved.storageProvider)
      : current.storageProvider
    const nextStoreNamespace = isPromotingPendingPlaceholder
      ? (input.storeNamespace ?? resolved.storeNamespace)
      : current.storeNamespace
    const nextObjectKey = isPromotingPendingPlaceholder
      ? (input.objectKey || resolved.objectKey)
      : current.objectKey
    let nextIsProtected = Boolean(current.isProtected)
    let nextProtectionReason = current.protectionReason
    let nextUnreferencedSince = current.unreferencedSince
    let nextRetentionEligibleAt = current.retentionEligibleAt

    if (isPromotingPendingPlaceholder && resolved.requiresManualReview && !isManualAdminProtection(current)) {
      nextIsProtected = true
      nextProtectionReason = `${AUTO_OWNERSHIP_PROTECTION_PREFIX}${resolved.reason || 'Unknown classification'}`
      nextLifecycle = 'REQUIRES_REVIEW'
    }

    // R31-04 / F311-03: Reconcile ownership classification drift safely (including custom storage providers)
    if (
      !isPromotingPendingPlaceholder
      && current.classification === 'MANAGED_STORAGE'
      && (resolved.classification === 'UNKNOWN_REQUIRES_REVIEW' || resolved.classification === 'EXTERNAL_PROVIDER')
    ) {
      nextClassification = resolved.classification
      nextIsProtected = true
      nextUnreferencedSince = null
      nextRetentionEligibleAt = null
      if (isManualAdminProtection(current)) {
        nextLifecycle = 'PROTECTED'
      } else {
        const defaultReason = resolved.classification === 'EXTERNAL_PROVIDER'
          ? 'Custom storage ownership lost'
          : 'Ambiguous ownership'
        nextProtectionReason = `${AUTO_OWNERSHIP_PROTECTION_PREFIX}${resolved.reason || defaultReason}`
        nextLifecycle = 'REQUIRES_REVIEW'
      }
    } else if (
      !isPromotingPendingPlaceholder
      && (current.classification === 'UNKNOWN_REQUIRES_REVIEW' || current.classification === 'EXTERNAL_PROVIDER')
      && resolved.classification === 'MANAGED_STORAGE'
      && input.allowOwnershipRestoration === true
    ) {
      nextClassification = 'MANAGED_STORAGE'
      if (current.storageProvider === 'external' && resolved.storageProvider === 'configured-media') {
        const conflicting = await executor
          .select({ id: mediaAssets.id })
          .from(mediaAssets)
          .where(
            and(
              eq(mediaAssets.storageProvider, 'configured-media'),
              eq(mediaAssets.storeNamespace, current.storeNamespace),
              eq(mediaAssets.objectKey, current.objectKey),
            ),
          )
          .limit(1)
        if (conflicting.length === 0) {
          nextStorageProvider = 'configured-media'
        }
      }
      if (isAutomaticOwnershipProtection(current)) {
        nextIsProtected = false
        nextProtectionReason = null
        if (nextLifecycle === 'REQUIRES_REVIEW' && nextVerification !== 'MISMATCH') {
          nextLifecycle = nextVerification === 'VERIFIED' ? 'PENDING_ATTACHMENT' : 'UPLOADED_UNVERIFIED'
        }
      } else if (isManualAdminProtection(current)) {
        nextIsProtected = true
        nextLifecycle = 'PROTECTED'
      }
    }

    const pickMeta = <T>(existingVal: T | null, incomingVal: T | null | undefined): T | null => {
      if (incomingVal === undefined || incomingVal === null) return existingVal
      if (preserveVerifiedMetadata && existingVal !== null) return existingVal
      return incomingVal
    }

    const nextCanonicalUrl = resolved.canonicalUrl
    const nextOriginalFilename = pickMeta(current.originalFilename, input.originalFilename)
    const nextContentType = mergeContentType(
      current.contentType,
      input.contentType,
      existingIsVerified,
      incomingIsVerified,
    )
    const nextDetectedMediaType = pickMeta(current.detectedMediaType, input.detectedMediaType)
    const nextSizeBytes = pickMeta(current.sizeBytes, input.sizeBytes)
    const nextSha256 = pickMeta(current.sha256, input.sha256)
    const nextWidth = pickMeta(current.width, input.width)
    const nextHeight = pickMeta(current.height, input.height)
    const nextDurationSeconds = pickMeta(current.durationSeconds, input.durationSeconds)
    const nextLastVerifiedAt =
      nextVerification === 'VERIFIED'
        ? (current.lastVerifiedAt ?? now)
        : current.lastVerifiedAt
    const nextUploadOperationId = current.uploadOperationId ?? input.uploadOperationId ?? null
    const nextAdminNote = input.adminNote !== undefined ? input.adminNote : current.adminNote

    const patch: Partial<typeof mediaAssets.$inferInsert> = {}
    if (nextStorageProvider !== current.storageProvider) patch.storageProvider = nextStorageProvider
    if (nextStoreNamespace !== current.storeNamespace) patch.storeNamespace = nextStoreNamespace
    if (nextObjectKey !== current.objectKey) patch.objectKey = nextObjectKey
    if (nextCanonicalUrl !== current.canonicalUrl) patch.canonicalUrl = nextCanonicalUrl
    if (nextClassification !== current.classification) patch.classification = nextClassification
    if (nextIsProtected !== Boolean(current.isProtected)) patch.isProtected = nextIsProtected
    if (nextProtectionReason !== current.protectionReason) patch.protectionReason = nextProtectionReason
    if (!datesEqual(nextUnreferencedSince, current.unreferencedSince)) patch.unreferencedSince = nextUnreferencedSince
    if (!datesEqual(nextRetentionEligibleAt, current.retentionEligibleAt)) patch.retentionEligibleAt = nextRetentionEligibleAt
    if (nextOriginalFilename !== current.originalFilename) patch.originalFilename = nextOriginalFilename
    if (nextContentType !== current.contentType) patch.contentType = nextContentType
    if (nextDetectedMediaType !== current.detectedMediaType) patch.detectedMediaType = nextDetectedMediaType
    if (nextSizeBytes !== current.sizeBytes) patch.sizeBytes = nextSizeBytes
    if (nextSha256 !== current.sha256) patch.sha256 = nextSha256
    if (nextWidth !== current.width) patch.width = nextWidth
    if (nextHeight !== current.height) patch.height = nextHeight
    if (nextDurationSeconds !== current.durationSeconds) patch.durationSeconds = nextDurationSeconds
    if (nextVerification !== current.verificationStatus) patch.verificationStatus = nextVerification
    if (nextLifecycle !== current.lifecycleStatus) patch.lifecycleStatus = nextLifecycle
    if (!datesEqual(nextLastVerifiedAt, current.lastVerifiedAt)) patch.lastVerifiedAt = nextLastVerifiedAt
    if (nextUploadOperationId !== current.uploadOperationId) patch.uploadOperationId = nextUploadOperationId
    if (nextAdminNote !== current.adminNote) patch.adminNote = nextAdminNote

    if (Object.keys(patch).length === 0) {
      return {
        id: current.id,
        classification: current.classification as MediaClassification,
        created: false,
        updated: false,
        action: 'unchanged',
      }
    }

    if (input.beforeUpdate) {
      await input.beforeUpdate(attempt)
    }

    // Atomic conditional Compare-And-Swap (CAS) update with strictly monotonic updatedAt:
    // Prevents stale-read concurrent writers from clobbering newer verification/lifecycle/protection state.
    patch.updatedAt = computeNextUpdatedAt(current.updatedAt, now.getTime())
    const updatedRows = await executor
      .update(mediaAssets)
      .set(patch)
      .where(
        and(
          eq(mediaAssets.id, current.id),
          eq(mediaAssets.updatedAt, current.updatedAt),
          eq(mediaAssets.verificationStatus, current.verificationStatus),
          eq(mediaAssets.lifecycleStatus, current.lifecycleStatus),
          eq(mediaAssets.isProtected, current.isProtected),
          eq(mediaAssets.classification, current.classification),
        ),
      )
      .returning({ id: mediaAssets.id })

    if (updatedRows.length > 0) {
      return {
        id: current.id,
        classification: nextClassification,
        created: false,
        updated: true,
        action: 'updated',
      }
    }

    // Another concurrent writer committed between our SELECT and UPDATE — re-read and re-merge atomically
    const refreshed = await executor
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, current.id))
      .limit(1)

    if (!refreshed[0]) {
      throw new MediaRegistryConcurrencyError(`Media asset "${current.id}" disappeared during concurrent update.`)
    }
    current = refreshed[0]
  }

  throw new MediaRegistryConcurrencyError(
    `Exceeded ${MAX_CAS_RETRIES} atomic CAS retry attempts while updating media asset "${current.id}".`,
  )
}

/**
 * Registers or updates a media asset idempotently by (storageProvider, storeNamespace, objectKey)
 * or uploadOperationId.
 *
 * - Compares effective metadata before issuing any UPDATE; unchanged records execute ZERO SQL writes
 *   and preserve their existing `updatedAt` timestamp.
 * - Preserves verified metadata against delayed or less-authoritative callbacks.
 * - Handles concurrent duplicate inserts safely under SQLite uniqueness constraints.
 * - Never persists temporary browser previews (`blob:` / `data:`).
 */
export async function registerMediaAsset(
  executor: DrizzleExecutor,
  input: RegisterUploadedAssetInput,
  clock: ClockFn = defaultClock,
): Promise<RegisterMediaAssetResult | null> {
  const resolved = resolveMediaIdentity(input.url, input.env)
  if (!resolved) return null

  // Never persist temporary browser previews to the media registry
  if (resolved.classification === 'TEMPORARY_PREVIEW') {
    return null
  }

  const provider = input.storageProvider || resolved.storageProvider
  const namespace = input.storeNamespace ?? resolved.storeNamespace
  const objectKey = input.objectKey || resolved.objectKey
  const now = clock()

  const findExisting = async (): Promise<typeof mediaAssets.$inferSelect | null> => {
    if (input.uploadOperationId) {
      const byOp = await executor
        .select()
        .from(mediaAssets)
        .where(eq(mediaAssets.uploadOperationId, input.uploadOperationId))
        .limit(1)

      if (byOp[0]) {
        const isPendingPlaceholder =
          byOp[0].lifecycleStatus === 'PENDING_UPLOAD'
          && byOp[0].objectKey.startsWith(PENDING_UPLOAD_KEY_PREFIX)

        if (
          isPendingPlaceholder
          || (
            byOp[0].storageProvider === provider
            && byOp[0].storeNamespace === namespace
            && byOp[0].objectKey === objectKey
          )
        ) {
          return byOp[0]
        }

        // Unsafe reuse of uploadOperationId for a different finalized media object
        throw new MediaUploadOperationConflictError(
          `Upload operation "${input.uploadOperationId}" is already bound to "${byOp[0].objectKey}" and cannot be reused for "${objectKey}".`,
        )
      }
    }

    const byIdentity = await executor
      .select()
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.storageProvider, provider),
          eq(mediaAssets.storeNamespace, namespace),
          eq(mediaAssets.objectKey, objectKey),
        ),
      )
      .limit(1)

    if (byIdentity[0]) {
      return byIdentity[0]
    }

    // F311-03: Preserve identity continuity across custom-storage ownership loss/restoration
    // (`configured-media` <-> `external`) for the exact same (storeNamespace, objectKey).
    if (provider === 'external' || provider === 'configured-media') {
      const alternateProvider = provider === 'external' ? 'configured-media' : 'external'
      const byAlternate = await executor
        .select()
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.storageProvider, alternateProvider),
            eq(mediaAssets.storeNamespace, namespace),
            eq(mediaAssets.objectKey, objectKey),
          ),
        )
        .limit(1)
      if (byAlternate[0]) {
        return byAlternate[0]
      }
    }

    return null
  }

  const existing = await findExisting()
  if (existing) {
    return await applyIdempotentAssetUpdate(executor, existing, {
      ...resolved,
      storageProvider: provider,
      storeNamespace: namespace,
      objectKey,
    }, input, clock)
  }

  // Insert new registry asset (with concurrent unique-constraint race recovery)
  const id = `med-${nanoid(10)}`
  const verificationStatus: MediaVerificationStatus = input.verificationStatus ?? 'UNVERIFIED'
  const lifecycleStatus: MediaLifecycleStatus =
    verificationStatus === 'MISMATCH'
      ? 'REQUIRES_REVIEW'
      : (
          input.lifecycleStatus
          ?? (resolved.requiresManualReview
            ? 'REQUIRES_REVIEW'
            : verificationStatus === 'VERIFIED'
              ? 'PENDING_ATTACHMENT'
              : 'UPLOADED_UNVERIFIED')
        )

  try {
    await executor.insert(mediaAssets).values({
      id,
      storageProvider: provider,
      storeNamespace: namespace,
      objectKey,
      canonicalUrl: resolved.canonicalUrl,
      classification: resolved.classification,
      originalFilename: input.originalFilename ?? null,
      contentType: input.contentType?.trim() || 'application/octet-stream',
      detectedMediaType: input.detectedMediaType ?? null,
      sizeBytes: input.sizeBytes ?? null,
      sha256: input.sha256 ?? null,
      width: input.width ?? null,
      height: input.height ?? null,
      durationSeconds: input.durationSeconds ?? null,
      lifecycleStatus,
      verificationStatus,
      isProtected: resolved.requiresManualReview,
      protectionReason: resolved.requiresManualReview
        ? `${AUTO_OWNERSHIP_PROTECTION_PREFIX}${resolved.reason || 'Unknown classification'}`
        : null,
      uploadOperationId: input.uploadOperationId ?? null,
      lastVerifiedAt: verificationStatus === 'VERIFIED' ? now : null,
      unreferencedSince: null,
      retentionEligibleAt: null,
      adminNote: input.adminNote ?? null,
      createdAt: now,
      updatedAt: now,
    })

    return {
      id,
      classification: resolved.classification,
      created: true,
      updated: false,
      action: 'inserted',
    }
  } catch (err) {
    if (!isUniqueConstraintError(err)) {
      throw err
    }

    // Another concurrent writer inserted the same identity (or uploadOperationId) first
    const winner = await findExisting()
    if (!winner) {
      throw err
    }
    return await applyIdempotentAssetUpdate(executor, winner, {
      ...resolved,
      storageProvider: provider,
      storeNamespace: namespace,
      objectKey,
    }, input, clock)
  }
}

export interface SyncFieldReferenceInput {
  entityType: MediaEntityType
  entityId: string
  fieldName: string
  locale?: string
  referenceKind?: MediaReferenceKind
  /** Current URL(s) referenced by this field (null/empty removes previous reference for this field) */
  urls: Array<string | null | undefined>
  retentionDays?: number
  env?: NodeJS.ProcessEnv
}

export interface SyncFieldReferenceResult {
  attachedAssetIds: string[]
  updatedReferenceAssetIds: string[]
  detachedAssetIds: string[]
  writes: RegistryWriteCounts
}

/**
 * Synchronizes logical media references for a specific (entityType, entityId, fieldName, locale).
 *
 * Designed to run INSIDE the parent entity's database transaction for atomicity.
 * - Preserves shared references on other records.
 * - Updates `referenceKind` when an existing reference transitions (e.g. draft <-> direct/embedded, active <-> unpublished).
 * - Performs ZERO SQL writes when the slot and asset states are already up to date.
 * - Reattaching an UNREFERENCED/RETENTION_ELIGIBLE asset immediately restores ACTIVE and cancels retention.
 * - Removing the final reference to an unprotected MANAGED_STORAGE asset starts the 30-day logical retention clock.
 * - Never calls any physical storage deletion method.
 */
export async function syncFieldMediaReferences(
  executor: DrizzleExecutor,
  input: SyncFieldReferenceInput,
  clock: ClockFn = defaultClock,
): Promise<SyncFieldReferenceResult> {
  const now = clock()
  const locale = input.locale ?? ''
  const referenceKind: MediaReferenceKind = input.referenceKind ?? 'direct'
  const retentionDays = input.retentionDays ?? DEFAULT_RETENTION_DAYS
  const writes = createEmptyWriteCounts()

  // 1. Existing references for this exact slot
  const existingRefs = await executor
    .select({
      id: mediaReferences.id,
      mediaAssetId: mediaReferences.mediaAssetId,
      referenceKind: mediaReferences.referenceKind,
    })
    .from(mediaReferences)
    .where(
      and(
        eq(mediaReferences.entityType, input.entityType),
        eq(mediaReferences.entityId, input.entityId),
        eq(mediaReferences.fieldName, input.fieldName),
        eq(mediaReferences.locale, locale),
      ),
    )

  // 2. Resolve and register desired managed/reviewable references (and preserve existing
  // custom-storage assets that transitioned to EXTERNAL_PROVIDER across ownership loss — F311-03).
  const desiredAssetIds = new Set<string>()
  for (const rawUrl of input.urls) {
    const resolved = resolveMediaIdentity(rawUrl, input.env)
    if (!resolved) continue

    if (resolved.classification === 'EXTERNAL_PROVIDER') {
      // Preserve historical relationship if this URL corresponds to an existing registered custom-storage asset
      const existingCustom = await executor
        .select({ id: mediaAssets.id })
        .from(mediaAssets)
        .where(
          and(
            inArray(mediaAssets.storageProvider, ['configured-media', 'external']),
            eq(mediaAssets.storeNamespace, resolved.storeNamespace),
            eq(mediaAssets.objectKey, resolved.objectKey),
          ),
        )
        .limit(1)
      if (!existingCustom[0]) {
        continue
      }
    } else if (resolved.classification !== 'MANAGED_STORAGE' && resolved.classification !== 'UNKNOWN_REQUIRES_REVIEW') {
      continue
    }

    const reg = await registerMediaAsset(
      executor,
      {
        url: resolved.canonicalUrl,
        storageProvider: resolved.storageProvider,
        storeNamespace: resolved.storeNamespace,
        objectKey: resolved.objectKey,
        env: input.env,
      },
      clock,
    )
    if (reg) {
      if (reg.action === 'inserted') {
        writes.assetsInserted += 1
        writes.totalMutatingStatements += 1
      } else if (reg.action === 'updated') {
        writes.assetsUpdated += 1
        writes.totalMutatingStatements += 1
      } else {
        writes.assetsUnchanged += 1
      }
      desiredAssetIds.add(reg.id)
    }
  }

  const existingByAssetId = new Map(existingRefs.map((r) => [r.mediaAssetId, r]))
  const attachedAssetIds: string[] = []
  const updatedReferenceAssetIds: string[] = []
  const detachedAssetIds: string[] = []

  // 3. Attach new references, update changed referenceKind, & ensure ACTIVE lifecycle
  for (const assetId of desiredAssetIds) {
    const existingRef = existingByAssetId.get(assetId)
    if (!existingRef) {
      try {
        await executor.insert(mediaReferences).values({
          id: `mref-${nanoid(10)}`,
          mediaAssetId: assetId,
          entityType: input.entityType,
          entityId: input.entityId,
          fieldName: input.fieldName,
          locale,
          referenceKind,
          createdAt: now,
          updatedAt: now,
        })
        attachedAssetIds.push(assetId)
        writes.referencesInserted += 1
        writes.totalMutatingStatements += 1
      } catch (err) {
        if (!isUniqueConstraintError(err)) throw err
        // Concurrent insert created the exact reference row; ensure referenceKind matches
        const raceRef = await executor
          .select({ id: mediaReferences.id, referenceKind: mediaReferences.referenceKind })
          .from(mediaReferences)
          .where(
            and(
              eq(mediaReferences.mediaAssetId, assetId),
              eq(mediaReferences.entityType, input.entityType),
              eq(mediaReferences.entityId, input.entityId),
              eq(mediaReferences.fieldName, input.fieldName),
              eq(mediaReferences.locale, locale),
            ),
          )
          .limit(1)
        if (raceRef[0] && raceRef[0].referenceKind !== referenceKind) {
          await executor
            .update(mediaReferences)
            .set({ referenceKind, updatedAt: now })
            .where(eq(mediaReferences.id, raceRef[0].id))
          updatedReferenceAssetIds.push(assetId)
          writes.referencesUpdated += 1
          writes.totalMutatingStatements += 1
        } else {
          writes.referencesUnchanged += 1
        }
      }
    } else if (existingRef.referenceKind !== referenceKind) {
      await executor
        .update(mediaReferences)
        .set({
          referenceKind,
          updatedAt: now,
        })
        .where(eq(mediaReferences.id, existingRef.id))
      updatedReferenceAssetIds.push(assetId)
      writes.referencesUpdated += 1
      writes.totalMutatingStatements += 1
    } else {
      writes.referencesUnchanged += 1
    }

    // Ensure asset is marked ACTIVE (or PROTECTED/REQUIRES_REVIEW) and retention clock is cleared
    // using atomic CAS so concurrent verification/protection updates are never clobbered.
    let assetStatusSynced = false
    for (let casAttempt = 0; casAttempt < MAX_CAS_RETRIES; casAttempt++) {
      const assetRows = await executor
        .select({
          id: mediaAssets.id,
          isProtected: mediaAssets.isProtected,
          protectionReason: mediaAssets.protectionReason,
          classification: mediaAssets.classification,
          verificationStatus: mediaAssets.verificationStatus,
          lifecycleStatus: mediaAssets.lifecycleStatus,
          unreferencedSince: mediaAssets.unreferencedSince,
          retentionEligibleAt: mediaAssets.retentionEligibleAt,
          updatedAt: mediaAssets.updatedAt,
        })
        .from(mediaAssets)
        .where(eq(mediaAssets.id, assetId))
        .limit(1)

      const asset = assetRows[0]
      if (!asset) {
        assetStatusSynced = true
        break
      }

      const nextStatus: MediaLifecycleStatus = isManualAdminProtection(asset)
        ? 'PROTECTED'
        : asset.verificationStatus === 'MISMATCH'
          ? 'REQUIRES_REVIEW'
          : asset.classification === 'UNKNOWN_REQUIRES_REVIEW' || asset.classification === 'EXTERNAL_PROVIDER'
            ? 'REQUIRES_REVIEW'
            : asset.isProtected
              ? 'PROTECTED'
              : 'ACTIVE'

      if (
        asset.lifecycleStatus === nextStatus
        && asset.unreferencedSince === null
        && asset.retentionEligibleAt === null
      ) {
        assetStatusSynced = true
        break
      }

      const updatedRows = await executor
        .update(mediaAssets)
        .set({
          lifecycleStatus: nextStatus,
          unreferencedSince: null,
          retentionEligibleAt: null,
          updatedAt: computeNextUpdatedAt(asset.updatedAt, now.getTime()),
        })
        .where(
          and(
            eq(mediaAssets.id, assetId),
            eq(mediaAssets.updatedAt, asset.updatedAt),
            eq(mediaAssets.verificationStatus, asset.verificationStatus),
            eq(mediaAssets.lifecycleStatus, asset.lifecycleStatus),
            eq(mediaAssets.isProtected, asset.isProtected),
          ),
        )
        .returning({ id: mediaAssets.id })

      if (updatedRows.length > 0) {
        writes.assetsUpdated += 1
        writes.totalMutatingStatements += 1
        assetStatusSynced = true
        break
      }
    }
    if (!assetStatusSynced) {
      throw new MediaRegistryConcurrencyError(
        `Exceeded ${MAX_CAS_RETRIES} atomic CAS retry attempts while activating media asset "${assetId}".`,
      )
    }
  }

  // 4. Detach references that were replaced or cleared
  const refIdsToDelete: string[] = []
  for (const [assetId, ref] of existingByAssetId.entries()) {
    if (!desiredAssetIds.has(assetId)) {
      refIdsToDelete.push(ref.id)
      detachedAssetIds.push(assetId)
    }
  }

  if (refIdsToDelete.length > 0) {
    await executor.delete(mediaReferences).where(inArray(mediaReferences.id, refIdsToDelete))
    writes.referencesDeleted += refIdsToDelete.length
    writes.totalMutatingStatements += 1
  }

  // 5. Recompute live reference counts from DB for detached assets (never rely on manual counters)
  for (const assetId of detachedAssetIds) {
    const mutated = await updateAssetStatusFromLiveReferences(executor, assetId, now, retentionDays)
    if (mutated) {
      writes.assetsUpdated += 1
      writes.totalMutatingStatements += 1
    }
  }

  return { attachedAssetIds, updatedReferenceAssetIds, detachedAssetIds, writes }
}

/**
 * Removes all logical media references belonging to a deleted application entity,
 * starting 30-day retention ONLY on assets that lost their final active reference.
 * Never deletes physical storage objects.
 */
export async function removeAllEntityMediaReferences(
  executor: DrizzleExecutor,
  entityType: MediaEntityType,
  entityId: string,
  clock: ClockFn = defaultClock,
  retentionDays = DEFAULT_RETENTION_DAYS,
): Promise<{ detachedAssetIds: string[]; writes: RegistryWriteCounts }> {
  const now = clock()
  const writes = createEmptyWriteCounts()
  const refs = await executor
    .select({ id: mediaReferences.id, mediaAssetId: mediaReferences.mediaAssetId })
    .from(mediaReferences)
    .where(and(eq(mediaReferences.entityType, entityType), eq(mediaReferences.entityId, entityId)))

  if (refs.length === 0) return { detachedAssetIds: [], writes }

  const detachedAssetIds = [...new Set(refs.map((r) => r.mediaAssetId))]
  await executor
    .delete(mediaReferences)
    .where(and(eq(mediaReferences.entityType, entityType), eq(mediaReferences.entityId, entityId)))
  writes.referencesDeleted += refs.length
  writes.totalMutatingStatements += 1

  for (const assetId of detachedAssetIds) {
    const mutated = await updateAssetStatusFromLiveReferences(executor, assetId, now, retentionDays)
    if (mutated) {
      writes.assetsUpdated += 1
      writes.totalMutatingStatements += 1
    }
  }

  return { detachedAssetIds, writes }
}

/**
 * Re-evaluates and updates an asset's lifecycle status based on live `media_references` count.
 * Returns `true` if a modifying SQL UPDATE was actually executed, `false` if already consistent.
 */
export async function updateAssetStatusFromLiveReferences(
  executor: DrizzleExecutor,
  assetId: string,
  now: Date,
  retentionDays: number = DEFAULT_RETENTION_DAYS,
): Promise<boolean> {
  for (let casAttempt = 0; casAttempt < MAX_CAS_RETRIES; casAttempt++) {
    const countRes = await executor
      .select({ count: sql<number>`count(*)` })
      .from(mediaReferences)
      .where(eq(mediaReferences.mediaAssetId, assetId))

    const remainingRefs = Number(countRes[0]?.count ?? 0)

    const assetRows = await executor
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, assetId))
      .limit(1)

    const asset = assetRows[0]
    if (!asset) return false

    let nextStatus: MediaLifecycleStatus
    let nextUnreferencedSince: Date | null = null
    let nextRetentionEligibleAt: Date | null = null

    if (isManualAdminProtection(asset)) {
      nextStatus = 'PROTECTED'
    } else if (asset.verificationStatus === 'MISMATCH') {
      nextStatus = 'REQUIRES_REVIEW'
    } else if (asset.classification !== 'MANAGED_STORAGE') {
      nextStatus =
        asset.classification === 'UNKNOWN_REQUIRES_REVIEW' || asset.classification === 'EXTERNAL_PROVIDER'
          ? 'REQUIRES_REVIEW'
          : 'ACTIVE'
    } else if (asset.isProtected) {
      nextStatus = 'PROTECTED'
    } else if (remainingRefs > 0) {
      nextStatus = 'ACTIVE'
    } else {
      // Preserve existing valid unreferencedSince if already set (idempotent reconciliation)
      nextUnreferencedSince = asset.unreferencedSince instanceof Date ? asset.unreferencedSince : now
      nextRetentionEligibleAt = computeRetentionEligibleAt(nextUnreferencedSince, retentionDays)
      nextStatus = now.getTime() >= nextRetentionEligibleAt.getTime() ? 'RETENTION_ELIGIBLE' : 'UNREFERENCED'
    }

    if (
      asset.lifecycleStatus === nextStatus
      && datesEqual(asset.unreferencedSince, nextUnreferencedSince)
      && datesEqual(asset.retentionEligibleAt, nextRetentionEligibleAt)
    ) {
      return false
    }

    const updatedRows = await executor
      .update(mediaAssets)
      .set({
        lifecycleStatus: nextStatus,
        unreferencedSince: nextUnreferencedSince,
        retentionEligibleAt: nextRetentionEligibleAt,
        updatedAt: computeNextUpdatedAt(asset.updatedAt, now.getTime()),
      })
      .where(
        and(
          eq(mediaAssets.id, assetId),
          eq(mediaAssets.updatedAt, asset.updatedAt),
          eq(mediaAssets.verificationStatus, asset.verificationStatus),
          eq(mediaAssets.lifecycleStatus, asset.lifecycleStatus),
          eq(mediaAssets.isProtected, asset.isProtected),
        ),
      )
      .returning({ id: mediaAssets.id })

    if (updatedRows.length > 0) {
      return true
    }
  }

  throw new MediaRegistryConcurrencyError(
    `Exceeded ${MAX_CAS_RETRIES} atomic CAS retry attempts while recalculating references for "${assetId}".`,
  )
}

/**
 * Sets or clears deliberate protection on a media asset.
 * Protected assets are permanently excluded from cleanup eligibility.
 */
export async function setMediaAssetProtection(
  executor: DrizzleExecutor,
  assetId: string,
  options: { isProtected: boolean; reason?: string | null },
  clock: ClockFn = defaultClock,
  retentionDays = DEFAULT_RETENTION_DAYS,
): Promise<void> {
  for (let casAttempt = 0; casAttempt < MAX_CAS_RETRIES; casAttempt++) {
    const now = clock()
    const rows = await executor
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, assetId))
      .limit(1)
    const asset = rows[0]
    if (!asset) return

    const nextUpdatedAt = computeNextUpdatedAt(asset.updatedAt, now.getTime())

    if (options.isProtected) {
      const rawReason = options.reason ?? 'Protected by administrator'
      // Ensure manual administrator protection is never misclassified as automatic ownership protection
      const cleanReason = rawReason.startsWith(AUTO_OWNERSHIP_PROTECTION_PREFIX)
        ? rawReason.slice(AUTO_OWNERSHIP_PROTECTION_PREFIX.length) || 'Protected by administrator'
        : rawReason
      const updated = await executor
        .update(mediaAssets)
        .set({
          isProtected: true,
          protectionReason: cleanReason,
          lifecycleStatus: 'PROTECTED',
          unreferencedSince: null,
          retentionEligibleAt: null,
          updatedAt: nextUpdatedAt,
        })
        .where(
          and(
            eq(mediaAssets.id, assetId),
            eq(mediaAssets.updatedAt, asset.updatedAt),
            eq(mediaAssets.isProtected, asset.isProtected),
            eq(mediaAssets.lifecycleStatus, asset.lifecycleStatus),
          ),
        )
        .returning({ id: mediaAssets.id })
      if (updated.length > 0) return
      continue
    }

    // Atomic single-step unprotect: recompute next lifecycle from live references before committing
    const countRes = await executor
      .select({ count: sql<number>`count(*)` })
      .from(mediaReferences)
      .where(eq(mediaReferences.mediaAssetId, assetId))
    const remainingRefs = Number(countRes[0]?.count ?? 0)

    let nextStatus: MediaLifecycleStatus
    let nextUnreferencedSince: Date | null = null
    let nextRetentionEligibleAt: Date | null = null

    if (asset.verificationStatus === 'MISMATCH') {
      nextStatus = 'REQUIRES_REVIEW'
    } else if (asset.classification !== 'MANAGED_STORAGE') {
      nextStatus =
        asset.classification === 'UNKNOWN_REQUIRES_REVIEW' || asset.classification === 'EXTERNAL_PROVIDER'
          ? 'REQUIRES_REVIEW'
          : 'ACTIVE'
    } else if (remainingRefs > 0) {
      nextStatus = 'ACTIVE'
    } else {
      nextUnreferencedSince = asset.unreferencedSince instanceof Date ? asset.unreferencedSince : now
      nextRetentionEligibleAt = computeRetentionEligibleAt(nextUnreferencedSince, retentionDays)
      nextStatus = now.getTime() >= nextRetentionEligibleAt.getTime() ? 'RETENTION_ELIGIBLE' : 'UNREFERENCED'
    }

    const updated = await executor
      .update(mediaAssets)
      .set({
        isProtected: false,
        protectionReason: null,
        lifecycleStatus: nextStatus,
        unreferencedSince: nextUnreferencedSince,
        retentionEligibleAt: nextRetentionEligibleAt,
        updatedAt: nextUpdatedAt,
      })
      .where(
        and(
          eq(mediaAssets.id, assetId),
          eq(mediaAssets.updatedAt, asset.updatedAt),
          eq(mediaAssets.isProtected, asset.isProtected),
          eq(mediaAssets.lifecycleStatus, asset.lifecycleStatus),
        ),
      )
      .returning({ id: mediaAssets.id })
    if (updated.length > 0) return
  }

  throw new MediaRegistryConcurrencyError(
    `Exceeded ${MAX_CAS_RETRIES} atomic CAS retry attempts while updating protection for "${assetId}".`,
  )
}

/**
 * Synchronizes multiple field reference slots with a SINGLE registry availability check
 * per transaction/request. Propagates partial-schema and unexpected DB/transaction errors.
 */
export async function syncMediaSlotsIfReady(
  executor: DrizzleExecutor,
  slots: SyncFieldReferenceInput[],
  clock: ClockFn = defaultClock,
  env: NodeJS.ProcessEnv = process.env,
): Promise<RegistryWriteCounts | null> {
  if (slots.length === 0) return null
  const availability = await checkMediaRegistryAvailability(executor, env)
  if (!availability.available) {
    return null
  }

  const totalWrites = createEmptyWriteCounts()
  for (const slot of slots) {
    const res = await syncFieldMediaReferences(executor, { ...slot, env: slot.env ?? env }, clock)
    mergeWriteCounts(totalWrites, res.writes)
  }
  return totalWrites
}

/**
 * Safe wrapper for application routes: syncs a single field's media references ONLY when
 * the registry is ready. Preserves pre-migration compatibility in `auto` mode and explicit
 * `disabled` rollback mode, while propagating partial-schema and unexpected DB failures.
 */
export async function syncFieldMediaReferencesIfReady(
  executor: DrizzleExecutor,
  input: SyncFieldReferenceInput,
  clock: ClockFn = defaultClock,
): Promise<SyncFieldReferenceResult | null> {
  const availability = await checkMediaRegistryAvailability(executor, input.env)
  if (!availability.available) {
    return null
  }
  return await syncFieldMediaReferences(executor, input, clock)
}

export async function removeAllEntityMediaReferencesIfReady(
  executor: DrizzleExecutor,
  entityType: MediaEntityType,
  entityId: string,
  clock: ClockFn = defaultClock,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ detachedAssetIds: string[]; writes: RegistryWriteCounts } | null> {
  const availability = await checkMediaRegistryAvailability(executor, env)
  if (!availability.available) {
    return null
  }
  return await removeAllEntityMediaReferences(executor, entityType, entityId, clock)
}
