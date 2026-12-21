import { and, eq, ne, or, sql } from 'drizzle-orm'
import { DirectUploadValidationError } from '../directUploadPolicy'
import { nanoid } from 'nanoid'
import type { db as defaultDb } from '../../db/client'
import {
  admins,
  adminSessions,
  bandMembers,
  bannedEmails,
  epkDocuments,
  fanSubmissions,
  galleryCategories,
  galleryItems,
  gigs,
  newsPosts,
  siteSettings,
  songs,
  videoCategories,
  videos,
  voiceMemos,
} from '../../db/schema'
import {
  computeNextUpdatedAt,
  parseExpectedUpdatedAtStrict,
} from '../optimisticConcurrency'
import {
  deriveDeterministicGalleryItemId,
  normalizeUploadOperationId,
} from '../uploadOperations'
import {
  buildAdminMediaSlots,
  buildBandMemberMediaSlots,
  buildEpkDocumentMediaSlots,
  buildFanSubmissionMediaSlots,
  buildGalleryItemMediaSlots,
  buildGigMediaSlots,
  buildNewsPostMediaSlots,
  buildSiteSettingMediaSlots,
  buildSongMediaSlots,
  buildVideoMediaSlots,
  buildVoiceMemoMediaSlots,
} from './references'
import {
  removeAllEntityMediaReferencesIfReady,
  syncMediaSlotsIfReady,
  type ClockFn,
  type DrizzleExecutor,
} from './registry'

export class ContentNotFoundError extends Error {
  readonly statusCode = 404
  constructor(message: string) {
    super(message)
    this.name = 'ContentNotFoundError'
  }
}

export class ContentConflictError extends Error {
  readonly statusCode = 409
  readonly code = 'CONFLICT'
  readonly currentUpdatedAt?: string
  constructor(message: string, currentUpdatedAt?: string) {
    super(message)
    this.name = 'ContentConflictError'
    this.currentUpdatedAt = currentUpdatedAt
  }
}

export class ContentBadRequestError extends Error {
  readonly statusCode = 400
  constructor(message: string) {
    super(message)
    this.name = 'ContentBadRequestError'
  }
}

export interface TransactionOptions {
  clock?: ClockFn
  env?: NodeJS.ProcessEnv
  /** Test-only hook invoked inside the transaction after parent persistence and before media sync. */
  afterParentWrite?: (tx: DrizzleExecutor) => Promise<void>
}

const defaultClock: ClockFn = () => new Date()

// =========================================================================
// SONGS
// =========================================================================

export interface SaveSongInput {
  id?: string
  title: string
  isOriginal: boolean
  originalArtist?: string | null
  lyricsBy?: string | null
  musicBy?: string | null
  embedProvider: 'spotify' | 'bandcamp' | 'youtube'
  embedUrl: string
  audioUrl?: string | null
  coverImage?: string | null
  duration?: number | null
  lyrics?: string | null
  lyricsEn?: string | null
  chords?: string | null
  releasedAt?: string | null
  expectedUpdatedAt?: unknown
}

function parseOptionalSongReleaseDate(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null || raw === '') return null
  if (typeof raw !== 'string') {
    throw new ContentBadRequestError('Ogiltigt släppdatum. Använd formatet ÅÅÅÅ-MM-DD.')
  }
  const trimmed = raw.trim()
  if (!trimmed) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (!match) {
    throw new ContentBadRequestError('Ogiltigt släppdatum. Använd formatet ÅÅÅÅ-MM-DD.')
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const check = new Date(Date.UTC(year, month - 1, day))
  if (
    check.getUTCFullYear() !== year
    || check.getUTCMonth() !== month - 1
    || check.getUTCDate() !== day
  ) {
    throw new ContentBadRequestError('Ogiltigt kalenderdatum för släppdatum.')
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export async function saveSongWithMedia(
  dbInstance: typeof defaultDb,
  input: SaveSongInput,
  options: TransactionOptions = {},
): Promise<{ id: string; updatedAt: Date; updated: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const parsedExpected = parseExpectedUpdatedAtStrict(input.expectedUpdatedAt)
  const parsedReleasedAt = parseOptionalSongReleaseDate(input.releasedAt)
  const id = input.id || `song-${nanoid(8)}`
  let savedUpdatedAt = clock()

  await dbInstance.transaction(async (tx) => {
    if (input.id) {
      const existingRows = await tx
        .select({ id: songs.id, updatedAt: songs.updatedAt })
        .from(songs)
        .where(eq(songs.id, input.id))
        .limit(1)

      const existing = existingRows[0]
      if (!existing) {
        throw new ContentNotFoundError('Låten hittades inte.')
      }

      savedUpdatedAt = computeNextUpdatedAt(existing.updatedAt, clock().getTime())

      const updatePayload: Record<string, unknown> = {
        title: input.title,
        isOriginal: input.isOriginal,
        originalArtist: input.originalArtist || null,
        lyricsBy: input.lyricsBy || null,
        musicBy: input.musicBy || null,
        embedProvider: input.embedProvider,
        embedUrl: input.embedUrl,
        audioUrl: input.audioUrl || null,
        coverImage: input.coverImage || null,
        duration: input.duration ?? null,
        lyrics: input.lyrics || null,
        lyricsEn: input.lyricsEn || null,
        chords: input.chords || null,
        updatedAt: savedUpdatedAt,
      }
      if (parsedReleasedAt !== undefined) {
        updatePayload.releasedAt = parsedReleasedAt
      }

      if (parsedExpected.mode === 'expected') {
        const updatedRows = await tx
          .update(songs)
          .set(updatePayload)
          .where(and(eq(songs.id, input.id), eq(songs.updatedAt, parsedExpected.date)))
          .returning({ id: songs.id })

        if (updatedRows.length === 0) {
          const latest = await tx
            .select({ updatedAt: songs.updatedAt })
            .from(songs)
            .where(eq(songs.id, input.id))
            .limit(1)
          const latestIso = latest[0]?.updatedAt instanceof Date
            ? latest[0].updatedAt.toISOString()
            : undefined
          throw new ContentConflictError(
            'En annan administratör har uppdaterat låten. Dina ändringar finns kvar.',
            latestIso,
          )
        }
      } else {
        const updatedRows = await tx
          .update(songs)
          .set(updatePayload)
          .where(eq(songs.id, input.id))
          .returning({ id: songs.id })
        if (updatedRows.length === 0) {
          throw new ContentNotFoundError('Låten hittades inte.')
        }
      }
    } else {
      await tx.insert(songs).values({
        id,
        title: input.title,
        isOriginal: input.isOriginal,
        originalArtist: input.originalArtist || null,
        lyricsBy: input.lyricsBy || null,
        musicBy: input.musicBy || null,
        embedProvider: input.embedProvider,
        embedUrl: input.embedUrl,
        audioUrl: input.audioUrl || null,
        coverImage: input.coverImage || null,
        duration: input.duration ?? null,
        lyrics: input.lyrics || null,
        lyricsEn: input.lyricsEn || null,
        chords: input.chords || null,
        releasedAt: parsedReleasedAt ?? null,
        createdAt: savedUpdatedAt,
        updatedAt: savedUpdatedAt,
      })
    }

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildSongMediaSlots({
        id,
        coverImage: input.coverImage || null,
        audioUrl: input.audioUrl || null,
        embedUrl: input.embedUrl,
      }),
      clock,
      env,
    )
  })

  return { id, updatedAt: savedUpdatedAt, updated: Boolean(input.id) }
}

export async function deleteSongWithMedia(
  dbInstance: typeof defaultDb,
  id: string,
  options: TransactionOptions = {},
): Promise<{ deleted: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  let deleted = false

  await dbInstance.transaction(async (tx) => {
    const removed = await tx.delete(songs).where(eq(songs.id, id)).returning({ id: songs.id })
    deleted = removed.length > 0
    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }
    await removeAllEntityMediaReferencesIfReady(tx, 'song', id, clock, env)
  })

  return { deleted }
}

// =========================================================================
// NEWS POSTS
// =========================================================================

export interface SaveNewsPostInput {
  id?: string
  titleSv: string
  titleEn?: string | null
  bodySv: string
  bodyEn?: string | null
  coverImageUrl?: string | null
  publishedAt: Date | null
  expectedUpdatedAt?: unknown
}

export async function saveNewsPostWithMedia(
  dbInstance: typeof defaultDb,
  input: SaveNewsPostInput,
  options: TransactionOptions = {},
): Promise<{ id: string; updatedAt: Date; updated: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const parsedExpected = parseExpectedUpdatedAtStrict(input.expectedUpdatedAt)
  const isUpdate = Boolean(input.id)
  const id = input.id || `news-${nanoid(8)}`
  let savedUpdatedAt = clock()

  const baseValues = {
    titleSv: input.titleSv,
    titleEn: input.titleEn || null,
    bodySv: input.bodySv,
    bodyEn: input.bodyEn || null,
    coverImageUrl: input.coverImageUrl || null,
    publishedAt: input.publishedAt,
  }

  await dbInstance.transaction(async (tx) => {
    if (isUpdate) {
      const existingRows = await tx
        .select({ id: newsPosts.id, updatedAt: newsPosts.updatedAt })
        .from(newsPosts)
        .where(eq(newsPosts.id, id))
        .limit(1)

      const existing = existingRows[0]
      if (!existing) {
        throw new ContentNotFoundError('Nyhetsinlägget hittades inte.')
      }

      savedUpdatedAt = computeNextUpdatedAt(existing.updatedAt, clock().getTime())

      if (parsedExpected.mode === 'expected') {
        const updatedRows = await tx
          .update(newsPosts)
          .set({ ...baseValues, updatedAt: savedUpdatedAt })
          .where(and(eq(newsPosts.id, id), eq(newsPosts.updatedAt, parsedExpected.date)))
          .returning({ id: newsPosts.id })

        if (updatedRows.length === 0) {
          const latest = await tx
            .select({ updatedAt: newsPosts.updatedAt })
            .from(newsPosts)
            .where(eq(newsPosts.id, id))
            .limit(1)
          const latestIso = latest[0]?.updatedAt instanceof Date
            ? latest[0].updatedAt.toISOString()
            : undefined
          throw new ContentConflictError(
            'En annan administratör har uppdaterat inlägget. Dina ändringar finns kvar.',
            latestIso,
          )
        }
      } else {
        const updatedRows = await tx
          .update(newsPosts)
          .set({ ...baseValues, updatedAt: savedUpdatedAt })
          .where(eq(newsPosts.id, id))
          .returning({ id: newsPosts.id })
        if (updatedRows.length === 0) {
          throw new ContentNotFoundError('Nyhetsinlägget hittades inte.')
        }
      }
    } else {
      await tx.insert(newsPosts).values({
        id,
        ...baseValues,
        createdAt: savedUpdatedAt,
        updatedAt: savedUpdatedAt,
      })
    }

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildNewsPostMediaSlots(
        {
          id,
          coverImageUrl: baseValues.coverImageUrl,
          bodySv: baseValues.bodySv,
          bodyEn: baseValues.bodyEn,
          publishedAt: baseValues.publishedAt,
        },
        clock(),
      ),
      clock,
      env,
    )
  })

  return { id, updatedAt: savedUpdatedAt, updated: isUpdate }
}

export async function deleteNewsPostWithMedia(
  dbInstance: typeof defaultDb,
  id: string,
  options: TransactionOptions = {},
): Promise<{ deleted: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  let deleted = false

  await dbInstance.transaction(async (tx) => {
    const removed = await tx.delete(newsPosts).where(eq(newsPosts.id, id)).returning({ id: newsPosts.id })
    deleted = removed.length > 0
    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }
    await removeAllEntityMediaReferencesIfReady(tx, 'news_post', id, clock, env)
  })

  return { deleted }
}

// =========================================================================
// GIG POSTER & GIG DELETE
// =========================================================================

export async function saveGigPosterWithMedia(
  dbInstance: typeof defaultDb,
  input: { gigId: string; posterUrl: string; expectedUpdatedAt?: unknown },
  options: TransactionOptions = {},
): Promise<{ gigId: string; posterUrl: string; updatedAt: Date }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const parsedExpected = parseExpectedUpdatedAtStrict(input.expectedUpdatedAt)
  let nextUpdatedAt = clock()

  await dbInstance.transaction(async (tx) => {
    const existingRows = await tx
      .select({ id: gigs.id, updatedAt: gigs.updatedAt })
      .from(gigs)
      .where(eq(gigs.id, input.gigId))
      .limit(1)

    const existing = existingRows[0]
    if (!existing) {
      throw new ContentNotFoundError('Spelningen hittades inte.')
    }

    nextUpdatedAt = computeNextUpdatedAt(existing.updatedAt, clock().getTime())

    if (parsedExpected.mode === 'expected') {
      const updatedRows = await tx
        .update(gigs)
        .set({
          posterUrl: input.posterUrl,
          updatedAt: nextUpdatedAt,
        })
        .where(and(eq(gigs.id, input.gigId), eq(gigs.updatedAt, parsedExpected.date)))
        .returning({ id: gigs.id })

      if (updatedRows.length === 0) {
        const latest = await tx
          .select({ updatedAt: gigs.updatedAt })
          .from(gigs)
          .where(eq(gigs.id, input.gigId))
          .limit(1)
        const latestIso = latest[0]?.updatedAt instanceof Date
          ? latest[0].updatedAt.toISOString()
          : undefined
        throw new ContentConflictError(
          'En annan administratör har uppdaterat spelningen. Dina ändringar finns kvar.',
          latestIso,
        )
      }
    } else {
      const updatedRows = await tx
        .update(gigs)
        .set({
          posterUrl: input.posterUrl,
          updatedAt: nextUpdatedAt,
        })
        .where(eq(gigs.id, input.gigId))
        .returning({ id: gigs.id })
      if (updatedRows.length === 0) {
        throw new ContentNotFoundError('Spelningen hittades inte.')
      }
    }

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildGigMediaSlots({ id: input.gigId, posterUrl: input.posterUrl }, { includePoster: true, includeNotes: false }),
      clock,
      env,
    )
  })

  return { gigId: input.gigId, posterUrl: input.posterUrl, updatedAt: nextUpdatedAt }
}

export async function deleteGigWithMedia(
  dbInstance: typeof defaultDb,
  id: string,
  options: TransactionOptions = {},
): Promise<{ deleted: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  let deleted = false

  await dbInstance.transaction(async (tx) => {
    const removed = await tx.delete(gigs).where(eq(gigs.id, id)).returning({ id: gigs.id })
    deleted = removed.length > 0
    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }
    await removeAllEntityMediaReferencesIfReady(tx, 'gig', id, clock, env)
  })

  return { deleted }
}

// =========================================================================
// BAND MEMBERS
// =========================================================================

async function editorVersion(tx: DrizzleExecutor, table: typeof bandMembers | typeof galleryItems | typeof videos,
  id: string, version: unknown) {
  const [record] = await tx.select({ updatedAt: table.updatedAt }).from(table).where(eq(table.id, id)).limit(1)
  if (!record) throw new ContentNotFoundError('Posten finns inte längre.')
  const expected = parseExpectedUpdatedAtStrict(version)
  if (expected.mode === 'omitted') throw new ContentBadRequestError('Versionsuppgift saknas. Öppna posten igen.')
  if (record.updatedAt.getTime() !== expected.timestampMs) {
    throw new ContentConflictError('Posten har ändrats. Ditt utkast finns kvar.', record.updatedAt.toISOString())
  }
  return expected.date
}

export interface SaveBandMemberInput {
  expectedUpdatedAt?: unknown
  id: string
  name: string
  role: string
  roleEn?: string | null
  bioSv?: string
  bioEn?: string
  photoUrl?: string | null
  gearSv?: string | null
  gearEn?: string | null
  favoriteChord?: string | null
  favoriteChordEn?: string | null
  weaknessSv?: string | null
  weaknessEn?: string | null
  coffeeConsumption?: string | null
  coffeeConsumptionEn?: string | null
}

export async function saveBandMemberWithMedia(
  dbInstance: typeof defaultDb,
  input: SaveBandMemberInput,
  options: TransactionOptions = {},
): Promise<{ id: string }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  let now = clock()

  await dbInstance.transaction(async (tx) => {
    const expected = await editorVersion(tx, bandMembers, input.id, input.expectedUpdatedAt)
    now = computeNextUpdatedAt(expected, now.getTime())
    const updatedRows = await tx
      .update(bandMembers)
      .set({
        name: input.name,
        role: input.role,
        roleEn: input.roleEn || null,
        bioSv: input.bioSv || '',
        bioEn: input.bioEn || '',
        photoUrl: input.photoUrl || null,
        gearSv: input.gearSv || null,
        gearEn: input.gearEn || null,
        favoriteChord: input.favoriteChord || null,
        favoriteChordEn: input.favoriteChordEn || null,
        weaknessSv: input.weaknessSv || null,
        weaknessEn: input.weaknessEn || null,
        coffeeConsumption: input.coffeeConsumption || null,
        coffeeConsumptionEn: input.coffeeConsumptionEn || null,
        updatedAt: now,
      })
      .where(and(eq(bandMembers.id, input.id), eq(bandMembers.updatedAt, expected)))
      .returning({ id: bandMembers.id })

    if (updatedRows.length === 0) {
      throw new ContentConflictError('Posten har ändrats. Ditt utkast finns kvar.')
    }

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildBandMemberMediaSlots({ id: input.id, photoUrl: input.photoUrl || null }),
      clock,
      env,
    )
  })

  return { id: input.id }
}

// =========================================================================
// GALLERY ITEMS
// =========================================================================

export interface SaveGalleryItemInput {
  expectedUpdatedAt?: unknown
  id?: string
  /** Optional uploadOperationId for idempotent batch/admin gallery creation (F32B1-03) */
  uploadOperationId?: string
  category?: 'photo' | 'video' | 'fan_central'
  subcategoryId?: string | null
  mediaUrl: string
  frameStyle?: 'polaroid' | 'black' | 'taped' | 'grunge' | 'wood' | 'pinned' | 'random'
  rotation?: number
  captionSv?: string | null
  captionEn?: string | null
  altTextSv?: string
  altTextEn?: string | null
  takenAt?: Date | string | number | null
  isEpk?: boolean
  epkTitleSv?: string | null
  epkTitleEn?: string | null
  epkResolution?: string | null
  showOnBandPage?: boolean
}

function parseOptionalGalleryTakenAt(raw: Date | string | number | null | undefined): Date | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null || raw === '') return null
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
    if (dateOnly) {
      const year = Number(dateOnly[1])
      const month = Number(dateOnly[2])
      const day = Number(dateOnly[3])
      const d = new Date(Date.UTC(year, month - 1, day, 12, 0, 0))
      if (d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day) {
        return d
      }
      throw new ContentBadRequestError('Ogiltigt fotodatum.')
    }
  }
  const d = raw instanceof Date ? new Date(raw.getTime()) : new Date(raw)
  if (Number.isNaN(d.getTime())) {
    throw new ContentBadRequestError('Ogiltigt fotodatum.')
  }
  return d
}

export async function saveGalleryItemWithMedia(
  dbInstance: typeof defaultDb,
  input: SaveGalleryItemInput,
  options: TransactionOptions = {},
): Promise<{ id: string; updated: boolean; deduplicated?: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const normalizedOpId = !input.id && input.uploadOperationId
    ? normalizeUploadOperationId(input.uploadOperationId)
    : undefined
  const id = input.id || (normalizedOpId ? deriveDeterministicGalleryItemId(normalizedOpId) : `gal-${nanoid(8)}`)
  let now = clock()
  let deduplicated = false
  const parsedTakenAt = parseOptionalGalleryTakenAt(input.takenAt)

  await dbInstance.transaction(async (tx) => {
    const expected = input.id ? await editorVersion(tx, galleryItems, input.id, input.expectedUpdatedAt) : undefined
    if (expected) now = computeNextUpdatedAt(expected, now.getTime())

    const effectiveCategory = input.category || 'photo'
    let resolvedSubcategoryId: string | null | undefined = input.subcategoryId
    if (effectiveCategory === 'fan_central') {
      resolvedSubcategoryId = null
    } else if (resolvedSubcategoryId !== undefined) {
      const trimmed = typeof resolvedSubcategoryId === 'string' ? resolvedSubcategoryId.trim() : ''
      if (!trimmed) {
        resolvedSubcategoryId = null
      } else {
        const [cat] = await tx
          .select({ id: galleryCategories.id })
          .from(galleryCategories)
          .where(eq(galleryCategories.id, trimmed))
          .limit(1)
        if (!cat) {
          throw new ContentBadRequestError('Vald underkategori finns inte längre. Ladda om och försök igen.')
        }
        resolvedSubcategoryId = cat.id
      }
    }

    const payload: Record<string, unknown> = {
      category: effectiveCategory,
      mediaUrl: input.mediaUrl,
      frameStyle: input.frameStyle || 'random',
      rotation: Number.isFinite(input.rotation) ? Number(input.rotation) : 0,
      captionSv: input.captionSv || null,
      captionEn: input.captionEn || null,
      altTextSv: input.altTextSv || 'Det 7:e Gunget bild',
      altTextEn: input.altTextEn || 'Det 7:e Gunget photo',
      isEpk: Boolean(input.isEpk),
      epkTitleSv: input.epkTitleSv || null,
      epkTitleEn: input.epkTitleEn || null,
      epkResolution: input.epkResolution || null,
      showOnBandPage: Boolean(input.showOnBandPage),
      updatedAt: now,
    }
    if (resolvedSubcategoryId !== undefined) {
      payload.subcategoryId = resolvedSubcategoryId
    }
    if (parsedTakenAt !== undefined) {
      payload.takenAt = parsedTakenAt
    }

    if (input.id) {
      const updatedRows = await tx
        .update(galleryItems)
        .set(payload)
        .where(and(eq(galleryItems.id, input.id), eq(galleryItems.updatedAt, expected!)))
        .returning({ id: galleryItems.id })
      if (updatedRows.length === 0) {
        throw new ContentConflictError('Posten har ändrats. Ditt utkast finns kvar.')
      }
    } else {
      if (normalizedOpId) {
        const existingOpItem = await tx
          .select({ id: galleryItems.id, mediaUrl: galleryItems.mediaUrl })
          .from(galleryItems)
          .where(eq(galleryItems.id, id))
          .limit(1)
        if (existingOpItem[0]) {
          if (existingOpItem[0].mediaUrl !== input.mediaUrl) {
            throw new DirectUploadValidationError('Uppladdnings-ID:t gäller en annan bild.', 409, 'UPLOAD_OPERATION_CONFLICT')
          }
          deduplicated = true
          return
        }
      }
      await tx.insert(galleryItems).values({
        id,
        category: effectiveCategory,
        subcategoryId: resolvedSubcategoryId ?? null,
        mediaUrl: input.mediaUrl,
        frameStyle: input.frameStyle || 'random',
        rotation: Number.isFinite(input.rotation) ? Number(input.rotation) : 0,
        captionSv: input.captionSv || null,
        captionEn: input.captionEn || null,
        altTextSv: input.altTextSv || 'Det 7:e Gunget bild',
        altTextEn: input.altTextEn || 'Det 7:e Gunget photo',
        takenAt: parsedTakenAt ?? null,
        isEpk: Boolean(input.isEpk),
        epkTitleSv: input.epkTitleSv || null,
        epkTitleEn: input.epkTitleEn || null,
        epkResolution: input.epkResolution || null,
        showOnBandPage: Boolean(input.showOnBandPage),
        createdAt: now,
        updatedAt: now,
      })
    }

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildGalleryItemMediaSlots({ id, mediaUrl: input.mediaUrl }),
      clock,
      env,
    )
  })

  return { id, updated: Boolean(input.id), ...(deduplicated ? { deduplicated: true } : {}) }
}

export async function deleteGalleryItemWithMedia(
  dbInstance: typeof defaultDb,
  id: string,
  options: TransactionOptions = {},
): Promise<{ deleted: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  let deleted = false

  await dbInstance.transaction(async (tx) => {
    const removed = await tx.delete(galleryItems).where(eq(galleryItems.id, id)).returning({ id: galleryItems.id })
    deleted = removed.length > 0
    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }
    await removeAllEntityMediaReferencesIfReady(tx, 'gallery_item', id, clock, env)
  })

  return { deleted }
}

// =========================================================================
// EPK DOCUMENTS
// =========================================================================

export interface SaveEpkDocumentInput {
  id?: string
  titleSv: string
  titleEn?: string | null
  descriptionSv?: string | null
  descriptionEn?: string | null
  fileUrl: string
  fileType?: string
  fileSize?: string | null
  category?: string
  sortOrder?: number
  isActive: boolean
}

export async function saveEpkDocumentWithMedia(
  dbInstance: typeof defaultDb,
  input: SaveEpkDocumentInput,
  options: TransactionOptions = {},
): Promise<{ id: string; updated: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const id = input.id || `doc-${nanoid(8)}`
  const now = clock()

  await dbInstance.transaction(async (tx) => {
    const payload = {
      titleSv: input.titleSv,
      titleEn: input.titleEn || null,
      descriptionSv: input.descriptionSv || null,
      descriptionEn: input.descriptionEn || null,
      fileUrl: input.fileUrl,
      fileType: input.fileType || 'pdf',
      fileSize: input.fileSize || null,
      category: input.category || 'poster',
      sortOrder: input.sortOrder || 0,
      isActive: input.isActive,
      updatedAt: now,
    }

    if (input.id) {
      const updatedRows = await tx
        .update(epkDocuments)
        .set(payload)
        .where(eq(epkDocuments.id, input.id))
        .returning({ id: epkDocuments.id })
      if (updatedRows.length === 0) {
        throw new ContentNotFoundError('EPK-dokumentet hittades inte.')
      }
    } else {
      await tx.insert(epkDocuments).values({
        id,
        ...payload,
        createdAt: now,
      })
    }

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildEpkDocumentMediaSlots({ id, fileUrl: input.fileUrl, isActive: input.isActive }),
      clock,
      env,
    )
  })

  return { id, updated: Boolean(input.id) }
}

export async function toggleEpkDocumentActiveWithMedia(
  dbInstance: typeof defaultDb,
  id: string,
  options: TransactionOptions = {},
): Promise<{ id: string; isActive: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const now = clock()
  let nextActive = false

  await dbInstance.transaction(async (tx) => {
    const [doc] = await tx.select().from(epkDocuments).where(eq(epkDocuments.id, id)).limit(1)
    if (!doc) {
      throw new ContentNotFoundError('Dokument hittades inte.')
    }

    nextActive = !doc.isActive
    const updatedRows = await tx
      .update(epkDocuments)
      .set({ isActive: nextActive, updatedAt: now })
      .where(eq(epkDocuments.id, id))
      .returning({ id: epkDocuments.id })
    if (updatedRows.length === 0) {
      throw new ContentNotFoundError('Dokument hittades inte.')
    }

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildEpkDocumentMediaSlots({ id: doc.id, fileUrl: doc.fileUrl, isActive: nextActive }),
      clock,
      env,
    )
  })

  return { id, isActive: nextActive }
}

export async function deleteEpkDocumentWithMedia(
  dbInstance: typeof defaultDb,
  id: string,
  options: TransactionOptions = {},
): Promise<{ deleted: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  let deleted = false

  await dbInstance.transaction(async (tx) => {
    const removed = await tx.delete(epkDocuments).where(eq(epkDocuments.id, id)).returning({ id: epkDocuments.id })
    deleted = removed.length > 0
    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }
    await removeAllEntityMediaReferencesIfReady(tx, 'epk_document', id, clock, env)
  })

  return { deleted }
}

// =========================================================================
// VOICE MEMOS (IDEAS)
// =========================================================================

export interface CreateVoiceMemoInput {
  id?: string
  title: string
  audioUrl: string
  duration?: number
  key?: string | null
  bpm?: number | null
  tags?: string | null
  notes?: string | null
  recordedBy?: string | null
  linkedSongId?: string | null
}

export async function createVoiceMemoWithMedia(
  dbInstance: typeof defaultDb,
  input: CreateVoiceMemoInput,
  options: TransactionOptions = {},
): Promise<{ id: string }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const id = input.id || `memo-${nanoid(8)}`
  const now = clock()

  await dbInstance.transaction(async (tx) => {
    await tx.insert(voiceMemos).values({
      id,
      title: input.title,
      audioUrl: input.audioUrl,
      duration: input.duration ?? 0,
      key: input.key ?? null,
      bpm: input.bpm ?? null,
      tags: input.tags ?? null,
      notes: input.notes ?? null,
      recordedBy: input.recordedBy ?? null,
      linkedSongId: input.linkedSongId ?? null,
      createdAt: now,
      updatedAt: now,
    })

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildVoiceMemoMediaSlots({ id, audioUrl: input.audioUrl }),
      clock,
      env,
    )
  })

  return { id }
}

export async function deleteVoiceMemoWithMedia(
  dbInstance: typeof defaultDb,
  id: string,
  options: TransactionOptions = {},
): Promise<{ deleted: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  let deleted = false

  await dbInstance.transaction(async (tx) => {
    const removed = await tx.delete(voiceMemos).where(eq(voiceMemos.id, id)).returning({ id: voiceMemos.id })
    deleted = removed.length > 0
    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }
    await removeAllEntityMediaReferencesIfReady(tx, 'voice_memo', id, clock, env)
  })

  return { deleted }
}

// =========================================================================
// FAN SUBMISSIONS
// =========================================================================

export interface CreateFanSubmissionInput {
  id?: string
  mediaUrl: string
  caption?: string | null
  location?: string | null
  takenWhen?: string | null
  uploaderEmail: string
  uploaderName?: string | null
  rotation?: number
  fastenerType?: 'pin' | 'tape' | 'paperclip'
  pinColor?: string
  isMachineFan?: boolean
}

export async function createFanSubmissionWithMedia(
  dbInstance: typeof defaultDb,
  input: CreateFanSubmissionInput,
  options: TransactionOptions = {},
): Promise<{ id: string }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const id = input.id || `fan-${nanoid(8)}`
  const now = clock()

  await dbInstance.transaction(async (tx) => {
    await tx.insert(fanSubmissions).values({
      id,
      mediaUrl: input.mediaUrl,
      caption: input.caption ?? null,
      location: input.location ?? null,
      takenWhen: input.takenWhen ?? null,
      uploaderEmail: input.uploaderEmail,
      uploaderName: input.uploaderName ?? null,
      status: 'pending',
      rotation: input.rotation ?? 0,
      fastenerType: input.fastenerType ?? 'pin',
      pinColor: input.pinColor ?? 'random',
      isMachineFan: Boolean(input.isMachineFan),
      createdAt: now,
      updatedAt: now,
    })

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildFanSubmissionMediaSlots({ id, mediaUrl: input.mediaUrl, status: 'pending' }),
      clock,
      env,
    )
  })

  return { id }
}

export interface ReviewFanSubmissionInput {
  id: string
  action: 'approve' | 'reject' | 'delete'
  rotation?: number
  fastenerType?: 'pin' | 'tape' | 'paperclip'
  pinColor?: string
  caption?: string | null
  location?: string | null
  takenWhen?: string | null
  isMachineFan?: boolean
}

export async function reviewFanSubmissionWithMedia(
  dbInstance: typeof defaultDb,
  input: ReviewFanSubmissionInput,
  options: TransactionOptions = {},
): Promise<{ id: string; action: 'approve' | 'reject' | 'delete' }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const now = clock()

  await dbInstance.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(fanSubmissions)
      .where(eq(fanSubmissions.id, input.id))
      .limit(1)

    if (!existing) {
      throw new ContentNotFoundError('Bilden hittades inte.')
    }

    if (input.action === 'delete') {
      await tx.delete(fanSubmissions).where(eq(fanSubmissions.id, input.id))
      if (options.afterParentWrite) {
        await options.afterParentWrite(tx)
      }
      await removeAllEntityMediaReferencesIfReady(tx, 'fan_submission', input.id, clock, env)
      return
    }

    const nextStatus = input.action === 'approve' ? 'approved' : 'rejected'
    const updatePayload = input.action === 'approve'
      ? {
          status: 'approved' as const,
          reviewedAt: now,
          updatedAt: now,
          ...(input.rotation !== undefined ? { rotation: input.rotation } : {}),
          ...(input.fastenerType ? { fastenerType: input.fastenerType } : {}),
          ...(input.pinColor ? { pinColor: input.pinColor } : {}),
          ...(input.caption !== undefined ? { caption: input.caption } : {}),
          ...(input.location !== undefined ? { location: input.location } : {}),
          ...(input.takenWhen !== undefined ? { takenWhen: input.takenWhen } : {}),
          ...(input.isMachineFan !== undefined ? { isMachineFan: input.isMachineFan } : {}),
        }
      : {
          status: 'rejected' as const,
          reviewedAt: now,
          updatedAt: now,
        }

    const updatedRows = await tx
      .update(fanSubmissions)
      .set(updatePayload)
      .where(eq(fanSubmissions.id, input.id))
      .returning({ id: fanSubmissions.id })
    if (updatedRows.length === 0) {
      throw new ContentNotFoundError('Bilden hittades inte.')
    }

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildFanSubmissionMediaSlots({ id: existing.id, mediaUrl: existing.mediaUrl, status: nextStatus }),
      clock,
      env,
    )
  })

  return { id: input.id, action: input.action }
}

export async function banEmailAndRejectSubmissionsWithMedia(
  dbInstance: typeof defaultDb,
  input: {
    email: string
    reason: string
    bannedBy: string
    rejectPendingPhotos?: boolean
  },
  options: TransactionOptions = {},
): Promise<{ rejectedCount: number }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const now = clock()
  let rejectedCount = 0

  await dbInstance.transaction(async (tx) => {
    const existingBan = await tx
      .select({ id: bannedEmails.id })
      .from(bannedEmails)
      .where(eq(bannedEmails.email, input.email))
      .limit(1)

    if (existingBan.length === 0) {
      await tx.insert(bannedEmails).values({
        id: `ban-${nanoid(8)}`,
        email: input.email,
        reason: input.reason,
        bannedBy: input.bannedBy,
        bannedAt: now,
        createdAt: now,
        updatedAt: now,
      })
    }

    if (input.rejectPendingPhotos !== false) {
      const affected = await tx
        .update(fanSubmissions)
        .set({
          status: 'rejected',
          reviewedAt: now,
          updatedAt: now,
        })
        .where(eq(fanSubmissions.uploaderEmail, input.email))
        .returning({ id: fanSubmissions.id, mediaUrl: fanSubmissions.mediaUrl })

      rejectedCount = affected.length
      if (options.afterParentWrite) {
        await options.afterParentWrite(tx)
      }

      if (affected.length > 0) {
        const slots = affected.flatMap((row) =>
          buildFanSubmissionMediaSlots({ id: row.id, mediaUrl: row.mediaUrl, status: 'rejected' }),
        )
        await syncMediaSlotsIfReady(tx, slots, clock, env)
      }
    }
  })

  return { rejectedCount }
}

// =========================================================================
// VIDEOS
// =========================================================================

export interface SaveVideoInput {
  expectedUpdatedAt?: unknown
  id?: string
  youtubeId: string
  categoryId?: string | null
  title: string
  description?: string | null
  descriptionEn?: string | null
  url: string
  thumbnailUrl?: string | null
  publishedAt?: Date | null
  isActive: boolean
  sortOrder?: number
}

export async function saveVideoWithMedia(
  dbInstance: typeof defaultDb,
  input: SaveVideoInput,
  options: TransactionOptions = {},
): Promise<{ id: string; updated: boolean; updatedAt: Date }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const id = input.id || `vid-${nanoid(8)}`
  let now = clock()

  await dbInstance.transaction(async (tx) => {
    const expected = input.id ? await editorVersion(tx, videos, input.id, input.expectedUpdatedAt) : undefined
    if (expected) now = computeNextUpdatedAt(expected, now.getTime())

    let resolvedCategoryId: string | null | undefined = input.categoryId
    if (resolvedCategoryId !== undefined) {
      const trimmed = typeof resolvedCategoryId === 'string' ? resolvedCategoryId.trim() : ''
      if (!trimmed) {
        resolvedCategoryId = null
      } else {
        const [cat] = await tx
          .select({ id: videoCategories.id })
          .from(videoCategories)
          .where(eq(videoCategories.id, trimmed))
          .limit(1)
        if (!cat) {
          throw new ContentBadRequestError('Vald videokategori finns inte längre. Ladda om och försök igen.')
        }
        resolvedCategoryId = cat.id
      }
    }

    const payload: Record<string, unknown> = {
      title: input.title,
      description: input.description ?? null,
      descriptionEn: input.descriptionEn ?? null,
      url: input.url,
      youtubeId: input.youtubeId,
      thumbnailUrl: input.thumbnailUrl ?? null,
      publishedAt: input.publishedAt ?? now,
      isActive: input.isActive,
      sortOrder: input.sortOrder ?? 0,
      updatedAt: now,
    }
    if (resolvedCategoryId !== undefined) {
      payload.categoryId = resolvedCategoryId
    }

    if (input.id) {
      const [existingVideo] = await tx
        .select({ youtubeId: videos.youtubeId })
        .from(videos)
        .where(eq(videos.id, input.id))
        .limit(1)

      if (existingVideo && existingVideo.youtubeId !== input.youtubeId) {
        payload.youtubeViewCount = null
        payload.youtubeLikeCount = null
        payload.youtubeCommentCount = null
        payload.youtubeStatsSyncedAt = null
      }

      const updatedRows = await tx
        .update(videos)
        .set(payload)
        .where(and(eq(videos.id, input.id), eq(videos.updatedAt, expected!)))
        .returning({ id: videos.id })
      if (updatedRows.length === 0) {
        throw new ContentConflictError('Posten har ändrats. Ditt utkast finns kvar.')
      }
    } else {
      await tx.insert(videos).values({
        id,
        categoryId: resolvedCategoryId ?? null,
        title: input.title,
        description: input.description ?? null,
        descriptionEn: input.descriptionEn ?? null,
        url: input.url,
        youtubeId: input.youtubeId,
        thumbnailUrl: input.thumbnailUrl ?? null,
        publishedAt: input.publishedAt ?? now,
        isActive: input.isActive,
        sortOrder: input.sortOrder ?? 0,
        createdAt: now,
        updatedAt: now,
      })
    }

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildVideoMediaSlots({
        id,
        url: input.url,
        thumbnailUrl: input.thumbnailUrl ?? null,
        isActive: input.isActive,
      }),
      clock,
      env,
    )
  })

  return { id, updated: Boolean(input.id), updatedAt: now }
}

export async function deleteVideoWithMedia(
  dbInstance: typeof defaultDb,
  id: string,
  options: TransactionOptions = {},
): Promise<{ deleted: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  let deleted = false

  await dbInstance.transaction(async (tx) => {
    const removed = await tx.delete(videos).where(eq(videos.id, id)).returning({ id: videos.id })
    deleted = removed.length > 0
    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }
    await removeAllEntityMediaReferencesIfReady(tx, 'video', id, clock, env)
  })

  return { deleted }
}

// =========================================================================
// SITE SETTINGS
// =========================================================================

export async function saveSiteSettingsWithMedia(
  dbInstance: typeof defaultDb,
  entries: Array<{ key: string; value: string }>,
  options: TransactionOptions = {},
): Promise<void> {
  if (entries.length === 0) return
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const now = clock()

  await dbInstance.transaction(async (tx) => {
    for (const entry of entries) {
      await tx
        .insert(siteSettings)
        .values({
          key: entry.key,
          value: entry.value,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: siteSettings.key,
          set: {
            value: entry.value,
            updatedAt: now,
          },
        })
    }

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    const slots = entries.flatMap((entry) => buildSiteSettingMediaSlots(entry))
    await syncMediaSlotsIfReady(tx, slots, clock, env)
  })
}

// =========================================================================
// ADMINISTRATORS (EQUAL PERMISSIONS PRESERVED)
// =========================================================================

export async function updateAdminProfileWithMedia(
  dbInstance: typeof defaultDb,
  input: {
    id: string
    name: string
    email: string
    username: string
    avatarUrl: string | null
  },
  options: TransactionOptions = {},
): Promise<{ updatedAt: Date }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const now = clock()

  await dbInstance.transaction(async (tx) => {
    const existing = await tx
      .select({ id: admins.id })
      .from(admins)
      .where(
        and(
          ne(admins.id, input.id),
          or(
            sql`lower(${admins.email}) = ${input.email}`,
            sql`lower(${admins.username}) = ${input.username}`,
          ),
        ),
      )
      .limit(1)

    if (existing.length > 0) {
      throw new ContentConflictError(
        'En annan administratör använder redan denna e-postadress eller användarnamn',
      )
    }

    const updatedRows = await tx
      .update(admins)
      .set({
        name: input.name,
        email: input.email,
        username: input.username,
        avatarUrl: input.avatarUrl,
        updatedAt: now,
      })
      .where(eq(admins.id, input.id))
      .returning({ id: admins.id })

    if (updatedRows.length === 0) {
      throw new ContentNotFoundError('Administratören hittades inte.')
    }

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildAdminMediaSlots({ id: input.id, avatarUrl: input.avatarUrl }),
      clock,
      env,
    )
  })

  return { updatedAt: now }
}

export async function createAdminUserWithMedia(
  dbInstance: typeof defaultDb,
  input: {
    id?: string
    name: string
    email: string
    username: string
    role: string
    passwordHash: string
    salt: string
    avatarUrl: string | null
  },
  options: TransactionOptions = {},
): Promise<{ id: string; createdAt: Date }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  const id = input.id || `admin-${nanoid(8)}`
  const now = clock()

  await dbInstance.transaction(async (tx) => {
    const existing = await tx
      .select({ id: admins.id })
      .from(admins)
      .where(
        or(
          sql`lower(${admins.email}) = ${input.email}`,
          sql`lower(${admins.username}) = ${input.username}`,
        ),
      )
      .limit(1)

    if (existing.length > 0) {
      throw new ContentConflictError(
        'En administratör med denna e-post eller användarnamn finns redan',
      )
    }

    await tx.insert(admins).values({
      id,
      name: input.name,
      email: input.email,
      username: input.username,
      role: input.role,
      passwordHash: input.passwordHash,
      salt: input.salt,
      provider: 'credentials',
      avatarUrl: input.avatarUrl,
      createdAt: now,
      updatedAt: now,
    })

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await syncMediaSlotsIfReady(
      tx,
      buildAdminMediaSlots({ id, avatarUrl: input.avatarUrl }),
      clock,
      env,
    )
  })

  return { id, createdAt: now }
}

export async function deleteAdminUserWithMedia(
  dbInstance: typeof defaultDb,
  idToDelete: string,
  options: TransactionOptions = {},
): Promise<{ deleted: boolean }> {
  const clock = options.clock ?? defaultClock
  const env = options.env ?? process.env
  let deleted = false

  await dbInstance.transaction(async (tx) => {
    const allAdmins = await tx.select({ id: admins.id }).from(admins)
    if (allAdmins.length <= 1) {
      throw new ContentBadRequestError('Det måste finnas minst en administratör kvar i systemet')
    }

    await tx.delete(adminSessions).where(eq(adminSessions.userId, idToDelete))
    const removed = await tx.delete(admins).where(eq(admins.id, idToDelete)).returning({ id: admins.id })
    deleted = removed.length > 0

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    await removeAllEntityMediaReferencesIfReady(tx, 'admin', idToDelete, clock, env)
  })

  return { deleted }
}
