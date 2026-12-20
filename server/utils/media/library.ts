import { reviewedCoverHash, reviewedCoverSize } from '../../../shared/utils/reviewed-cover'
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm'
import { galleryItems, mediaAssets as assets } from '../../db/schema'
import { computeNextUpdatedAt } from '../optimisticConcurrency'
import { isTrustedMediaUrl } from '../storage/index'
import { discoverMediaAssetUsageLocations, type MediaUsageLocation } from './references'
import { checkMediaRegistryAvailability, type DrizzleExecutor } from './registry'
import { resolveMediaIdentity } from './resolver'

export const DISPLAY_NAME_MARKER = '[DISPLAY_NAME]'
export const MAX_DISPLAY_NAME_LENGTH = 120
const VALID_ASSET_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/
const VALID_SHA256_RE = /^[a-f0-9]{64}$/i

export class MediaLibraryError extends Error {
  readonly statusCode: number
  constructor(statusCode: number) {
    super('Media library request failed')
    this.statusCode = statusCode
  }
}

export function extractDisplayNameFromAdminNote(adminNote?: string | null): string | null {
  if (!adminNote || !adminNote.startsWith(DISPLAY_NAME_MARKER)) return null
  const nl = adminNote.indexOf('\n')
  const raw = nl === -1
    ? adminNote.slice(DISPLAY_NAME_MARKER.length)
    : adminNote.slice(DISPLAY_NAME_MARKER.length, nl)
  const trimmed = raw.trim()
  return trimmed || null
}

export function applyDisplayNameToAdminNote(
  adminNote: string | null | undefined,
  displayName: string | null,
): string | null {
  let remainder = adminNote ?? ''
  if (remainder.startsWith(DISPLAY_NAME_MARKER)) {
    const nl = remainder.indexOf('\n')
    remainder = nl === -1 ? '' : remainder.slice(nl + 1)
  }
  const cleanRemainder = remainder.trim()
  if (!displayName) {
    return cleanRemainder || null
  }
  return cleanRemainder
    ? `${DISPLAY_NAME_MARKER}${displayName}\n${cleanRemainder}`
    : `${DISPLAY_NAME_MARKER}${displayName}`
}

export function normalizeFriendlyDisplayName(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw !== 'string') invalid()
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (
    trimmed.length > MAX_DISPLAY_NAME_LENGTH
    || /\p{Cc}/u.test(trimmed)
    || trimmed.includes('[UPLOAD_OP_META]')
    || trimmed.includes(DISPLAY_NAME_MARKER)
    || /[@/\\]/.test(trimmed)
  ) {
    invalid()
  }
  return trimmed
}

function invalid(): never {
  throw new MediaLibraryError(400)
}

function parseFilters(query: Record<string, unknown>) {
  const keys = ['q', 'page', 'limit', 'sort', 'type', 'usage', 'status']
  for (const [key, value] of Object.entries(query)) {
    if (!keys.includes(key) || typeof value !== 'string') invalid()
  }
  function choice(key: string, values: string[]) {
    const value = String(query[key] ?? values[0])
    if (!values.includes(value)) invalid()
    return value
  }
  function number(key: string, fallback: number, max: number) {
    const value = String(query[key] ?? fallback)
    if (!/^[1-9]\d{0,5}$/.test(value) || Number(value) > max) invalid()
    return Number(value)
  }
  const q = String(query.q ?? '').trim()
  if (q.length > 100 || /\p{Cc}/u.test(q)) invalid()
  return {
    q,
    page: number('page', 1, 100000),
    limit: number('limit', 24, 60),
    sort: choice('sort', ['newest', 'oldest', 'name']),
    type: choice('type', ['all', 'image', 'audio', 'video', 'document', 'other']),
    usage: choice('usage', ['all', 'indexed', 'unindexed']),
    status: choice('status', ['all', 'protected', 'review', 'pending', 'verified', 'selectable']),
  }
}

// Never search hidden filenames (including fan submissions) or secret-bearing URL paths.
const linked = sql`r.media_asset_id = ${assets.id}`
const restricted = sql`(
  ${assets.classification} <> 'MANAGED_STORAGE'
  or ${assets.objectKey} like 'fan-central/%' or ${assets.objectKey} like '%/fan-%'
  or ${assets.objectKey} like 'fan-%'
  or exists (select 1 from media_references r where ${linked}
    and r.entity_type in ('fan_submission','site_setting','admin','voice_memo'))
)`
const safeOriginalName = sql<string | null>`case when ${restricted}
  or ${assets.originalFilename} is null
  or ${assets.originalFilename} like '%@%' or ${assets.originalFilename} like '%/%'
  or instr(${assets.originalFilename}, char(92)) > 0
  then null else nullif(trim(${assets.originalFilename}), '') end`
const customDisplayName = sql<string | null>`case when ${restricted}
  or ${assets.adminNote} is null
  or ${assets.adminNote} not like '[DISPLAY_NAME]%'
  then null
  else nullif(trim(case
    when instr(${assets.adminNote}, char(10)) > 0
      then substr(${assets.adminNote}, 15, instr(${assets.adminNote}, char(10)) - 15)
    else substr(${assets.adminNote}, 15)
  end), '') end`
const displayName = sql<string>`coalesce(${customDisplayName}, ${safeOriginalName}, ${assets.id})`
// SQLite's built-in lower() only folds ASCII. Include the Swedish alphabet explicitly.
const searchName = sql`replace(replace(replace(lower(${displayName}), 'Å', 'å'), 'Ä', 'ä'), 'Ö', 'ö')`
const searchOriginalName = sql`replace(replace(replace(lower(coalesce(${safeOriginalName}, '')), 'Å', 'å'), 'Ä', 'ä'), 'Ö', 'ö')`
const selectableImageFilter = sql`(${assets.classification} = 'MANAGED_STORAGE'
  and ${assets.isProtected} = 0
  and not ${restricted}
  and ${assets.verificationStatus} = 'VERIFIED'
  and ${assets.lifecycleStatus} in ('ACTIVE', 'PENDING_ATTACHMENT', 'UNREFERENCED')
  and ${assets.contentType} in ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'))`
const kind = sql<string>`case
  when ${assets.contentType} like 'image/%' then 'image'
  when ${assets.contentType} like 'audio/%' then 'audio'
  when ${assets.contentType} like 'video/%' then 'video'
  when ${assets.contentType} = 'application/pdf' then 'document'
  else 'other' end`
const indexed = sql`exists (select 1 from media_references r where ${linked})`
const indexedReferenceCount = sql<number>`(select count(*) from media_references r where ${linked})`.mapWith(Number)
const columns = {
  historical: sql<number>`case when ${assets.protectionReason} = 'Historical object pending manual review'
    and ${assets.uploadOperationId} is null and ${assets.adminNote} is null
    and ${assets.detectedMediaType} = ${assets.contentType} and length(${assets.sha256}) = 64
    then 1 else 0 end`.mapWith(Number),
  reviewedCover: sql<number>`case when ${assets.sha256} = ${reviewedCoverHash}
    and ${assets.detectedMediaType} = 'image/webp'
    and exists (select 1 from media_references r where ${linked}
      and r.entity_type = 'news_post' and r.field_name = 'cover_image_url')
    then 1 else 0 end`.mapWith(Number),
  id: assets.id, name: displayName, customName: customDisplayName, originalName: safeOriginalName,
  type: kind, contentType: assets.contentType,
  width: assets.width, height: assets.height, sizeBytes: assets.sizeBytes,
  durationSeconds: assets.durationSeconds, createdAt: assets.createdAt,
  verificationStatus: assets.verificationStatus, lifecycleStatus: assets.lifecycleStatus,
  isProtected: assets.isProtected, classification: assets.classification,
  indexedReferenceCount,
  restricted: sql<number>`case when ${restricted} then 1 else 0 end`,
  canonicalUrl: assets.canonicalUrl, storageProvider: assets.storageProvider,
  storeNamespace: assets.storeNamespace, objectKey: assets.objectKey,
}

function queryAssets(db: DrizzleExecutor) {
  return db.select(columns).from(assets)
}

function present(row: Awaited<ReturnType<typeof queryAssets>>[number], env: NodeJS.ProcessEnv) {
  const { canonicalUrl, storageProvider, storeNamespace, objectKey, restricted, reviewedCover, historical, ...item } = row
  const resolved = resolveMediaIdentity(canonicalUrl, env)
  const managed = item.classification === 'MANAGED_STORAGE' && resolved?.classification === 'MANAGED_STORAGE'
    && resolved.storageProvider === storageProvider && resolved.storeNamespace === storeNamespace
    && resolved.objectKey === objectKey && resolved.canonicalUrl === canonicalUrl
  const safeSource = managed && !restricted
    && !/[?#\\]/.test(canonicalUrl) && !objectKey.split('/').some(part => part === '..' || part === '.')
    && (storageProvider === 'local' || isTrustedMediaUrl(canonicalUrl, env))
  const image = /^image\/(jpeg|png|webp|gif|avif)$/.test(item.contentType)
  const safeImage = safeSource && !item.isProtected && image
  // Historical review never grants replacement eligibility or removes protection.
  const archive = safeSource && historical === 1 && storageProvider === 'vercel-blob'
    && item.isProtected && item.lifecycleStatus === 'PROTECTED' && item.verificationStatus === 'VERIFIED'
    && item.indexedReferenceCount === 0 && (image || item.contentType === 'audio/mpeg')
  const canPreview = safeImage && item.verificationStatus === 'VERIFIED'
    && ['ACTIVE', 'PENDING_ATTACHMENT', 'UNREFERENCED'].includes(item.lifecycleStatus)
  // previewUrl also authorizes replacement. Never use it for this exception.
  const displayOnly = safeImage && reviewedCover === 1 && storageProvider === 'vercel-blob'
    && item.verificationStatus === 'MISMATCH' && item.lifecycleStatus === 'REQUIRES_REVIEW'
    && item.contentType === 'image/jpeg' && item.sizeBytes === reviewedCoverSize
    && item.width === 1024 && item.height === 1024 && item.indexedReferenceCount === 1
  const filename = objectKey.split('/').pop()
  const name = archive && filename && !/[@%\\?#]/.test(filename) ? filename : item.name
  const originalName = restricted ? null
    : (item.originalName ?? (archive && filename && !/[@%\\?#]/.test(filename) ? filename : null))
  const customName = restricted ? null : item.customName
  const canRename = managed && !restricted && !item.isProtected
  return {
    ...item,
    name,
    customName,
    originalName,
    canRename,
    archiveSource: archive ? canonicalUrl : null,
    ownershipConfirmed: managed,
    previewUrl: canPreview ? canonicalUrl : null,
    reviewSource: displayOnly ? canonicalUrl : null,
  }
}

async function ready(db: DrizzleExecutor, env: NodeJS.ProcessEnv) {
  const state = await checkMediaRegistryAvailability(db, env, { fullSchemaCheck: true })
  if (!state.available) throw new MediaLibraryError(503)
}

export async function listLibraryAssets(db: DrizzleExecutor, query: Record<string, unknown>, env = process.env) {
  const f = parseFilters(query)
  await ready(db, env)
  // Search only filenames already safe to display, never hidden storage paths.
  const archiveMatches = f.q ? (await queryAssets(db).where(and(
    eq(assets.isProtected, true), eq(assets.protectionReason, 'Historical object pending manual review'),
  ))).map(row => present(row, env))
    .filter(item => item.archiveSource && item.name.toLowerCase().includes(f.q.toLowerCase()))
    .map(item => item.id) : []
  const where = and(
    f.q ? or(
      sql`instr(${searchName}, ${f.q.toLowerCase()}) > 0`,
      sql`instr(${searchOriginalName}, ${f.q.toLowerCase()}) > 0`,
      archiveMatches.length ? inArray(assets.id, archiveMatches) : undefined,
    ) : undefined,
    f.type === 'all' ? undefined : sql`${kind} = ${f.type}`,
    f.usage === 'all' ? undefined : f.usage === 'indexed' ? indexed : sql`not ${indexed}`,
    f.status === 'protected' ? eq(assets.isProtected, true)
      : f.status === 'selectable' ? selectableImageFilter
        : f.status === 'review' ? sql`(${assets.lifecycleStatus} = 'REQUIRES_REVIEW'
          or ${assets.verificationStatus} in ('MISSING','ERROR','MISMATCH')
          or ${assets.classification} = 'UNKNOWN_REQUIRES_REVIEW')`
          : f.status === 'pending' ? inArray(assets.lifecycleStatus, ['PENDING_UPLOAD', 'UPLOADED_UNVERIFIED'])
            : f.status === 'verified' ? eq(assets.verificationStatus, 'VERIFIED') : undefined,
  )
  const order = f.sort === 'name' ? sql`replace(replace(replace(${searchName}, 'å', '{'), 'ä', '|'), 'ö', '}')`
    : f.sort === 'oldest' ? asc(assets.createdAt) : desc(assets.createdAt)
  const rows = await queryAssets(db).where(where).orderBy(order, asc(assets.id))
    .limit(f.limit + 1).offset((f.page - 1) * f.limit)
  return {
    page: f.page, limit: f.limit, hasMore: rows.length > f.limit,
    items: rows.slice(0, f.limit).map(row => present(row, env)),
  }
}

export async function getLibraryItems(db: DrizzleExecutor, ids: string[], env = process.env) {
  if (!ids.length || ids.length > 60 || ids.some(id => !VALID_ASSET_ID_RE.test(id))) invalid()
  await ready(db, env)
  const rows = await queryAssets(db).where(inArray(assets.id, ids))
  return ids.map(id => {
    const row = rows.find(item => item.id === id)
    if (!row) throw new MediaLibraryError(404)
    return present(row, env)
  })
}

export async function getLibraryAsset(db: DrizzleExecutor, id: string, env = process.env) {
  return (await getLibraryItems(db, [id], env))[0]!
}

export async function getLibraryUsage(db: DrizzleExecutor, id: string, env = process.env) {
  const asset = await getLibraryAsset(db, id, env)
  const live = await discoverMediaAssetUsageLocations(db, asset.id, { env })
  if (live.asset?.id !== id) throw new MediaLibraryError(503)
  const galleryIds = live.verifiedUsageLocations.filter(l => l.entityType === 'gallery_item').map(l => l.entityId)
  const gallery = new Map<string, string[]>()
  for (let i = 0; i < galleryIds.length; i += 400) {
    const rows = await db.select({
      id: galleryItems.id, band: galleryItems.showOnBandPage, epk: galleryItems.isEpk,
      updatedAt: galleryItems.updatedAt,
    }).from(galleryItems).where(inArray(galleryItems.id, galleryIds.slice(i, i + 400)))
    for (const row of rows) {
      gallery.set(row.id + ':' + row.updatedAt.toISOString(), [
        'gallery', ...(row.band ? ['band'] : []), ...(row.epk ? ['epk'] : []),
      ])
    }
  }
  function location(l: MediaUsageLocation) {
    if (['site_setting', 'admin', 'fan_submission', 'voice_memo'].includes(l.entityType)) {
      return { entityType: l.entityType, publicationStatus: l.publicationStatus, restricted: true }
    }
    const presentations = l.entityType === 'gallery_item'
      ? gallery.get(l.entityId + ':' + l.parentUpdatedAt) : undefined
    if (l.entityType === 'gallery_item' && !presentations) throw new MediaLibraryError(503)
    return {
      entityType: l.entityType, entityId: l.entityId, fieldName: l.fieldName, locale: l.locale,
      label: l.entityLabel, publicationStatus: l.publicationStatus, referenceKind: l.referenceKind,
      parentUpdatedAt: l.parentUpdatedAt, requiresContextualHandling: l.requiresContextualHandling,
      verificationStatus: l.verificationStatus, presentations, restricted: false,
    }
  }
  const counts = {
    verifiedFields: live.verifiedUsageCount, missing: live.missingRegistryReferences.length,
    stale: live.staleRegistryReferences.length, unverified: live.unverifiedUsageLocations.length,
  }
  const locations = live.verifiedUsageLocations.map(location)
  return {
    id, counts, locations,
    needsReview: !asset.ownershipConfirmed || asset.verificationStatus !== 'VERIFIED'
      || asset.lifecycleStatus === 'REQUIRES_REVIEW' || counts.missing + counts.stale + counts.unverified > 0
      || counts.verifiedFields !== asset.indexedReferenceCount,
    separateBinaryDuplicateAssetIds: live.separateBinaryDuplicateAssetIds,
  }
}

export async function updateLibraryAssetDisplayName(
  db: DrizzleExecutor,
  id: string,
  rawDisplayName: unknown,
  env = process.env,
) {
  if (!VALID_ASSET_ID_RE.test(id)) invalid()
  const nextDisplayName = normalizeFriendlyDisplayName(rawDisplayName)
  await ready(db, env)
  const item = await getLibraryAsset(db, id, env)
  if (!item.canRename) {
    throw new MediaLibraryError(403)
  }
  const [rawRow] = await db.select({
    id: assets.id,
    adminNote: assets.adminNote,
    updatedAt: assets.updatedAt,
  }).from(assets).where(eq(assets.id, id))
  if (!rawRow) throw new MediaLibraryError(404)

  const nextAdminNote = applyDisplayNameToAdminNote(rawRow.adminNote, nextDisplayName)
  if (nextAdminNote === rawRow.adminNote) {
    return item
  }

  const nextUpdatedAt = computeNextUpdatedAt(rawRow.updatedAt)
  const updated = await db.update(assets)
    .set({ adminNote: nextAdminNote, updatedAt: nextUpdatedAt })
    .where(and(eq(assets.id, id), eq(assets.updatedAt, rawRow.updatedAt)))
    .returning({ id: assets.id })

  if (updated.length !== 1) {
    throw new MediaLibraryError(409)
  }
  return await getLibraryAsset(db, id, env)
}

export interface DuplicateLibraryImageMatch {
  asset: Awaited<ReturnType<typeof getLibraryAsset>>
  usage: Awaited<ReturnType<typeof getLibraryUsage>>
}

export async function findDuplicateLibraryImages(
  db: DrizzleExecutor,
  rawSha256: unknown,
  env = process.env,
): Promise<{ available: boolean; matches: DuplicateLibraryImageMatch[] }> {
  if (typeof rawSha256 !== 'string' || !VALID_SHA256_RE.test(rawSha256.trim())) invalid()
  const sha256 = rawSha256.trim().toLowerCase()
  const state = await checkMediaRegistryAvailability(db, env, { fullSchemaCheck: true })
  if (!state.available) {
    return { available: false, matches: [] }
  }

  const rows = await queryAssets(db)
    .where(and(eq(assets.sha256, sha256), selectableImageFilter))
    .orderBy(desc(indexedReferenceCount), desc(assets.createdAt), asc(assets.id))
    .limit(6)

  const matches: DuplicateLibraryImageMatch[] = []
  for (const row of rows) {
    const item = present(row, env)
    if (!item.previewUrl || !item.ownershipConfirmed || item.isProtected) continue
    try {
      const usage = await getLibraryUsage(db, item.id, env)
      if (usage.locations.some(loc => loc.restricted)) continue
      matches.push({ asset: item, usage })
    } catch {
      // Skip any candidate whose live usage cannot be verified safely
    }
  }
  return { available: true, matches }
}
