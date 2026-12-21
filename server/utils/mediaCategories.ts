import { and, asc, eq, ne, sql } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import type { db as defaultDb } from '../db/client'
import { galleryCategories, galleryItems, videoCategories, videos } from '../db/schema'
import { computeNextUpdatedAt, parseExpectedUpdatedAtStrict } from './optimisticConcurrency'
import { ContentBadRequestError, ContentConflictError, ContentNotFoundError } from './media/contentTransactions'
import type { DrizzleExecutor } from './media/registry'

export type CategoryTable = typeof galleryCategories

export interface CategoryRecord {
  id: string
  slug: string
  nameSv: string
  nameEn: string
  sortOrder: number
  createdAt: Date
  updatedAt: Date
}

export interface CategoryWithCount extends CategoryRecord {
  itemCount: number
}

export interface SaveCategoryInput {
  id?: string
  nameSv: string
  nameEn: string
  slug?: string
  sortOrder?: number
  expectedUpdatedAt?: unknown
}

export const GALLERY_SUGGESTED_CATEGORIES = [
  { slug: 'live', nameSv: 'Live', nameEn: 'Live' },
  { slug: 'backstage', nameSv: 'Backstage', nameEn: 'Backstage' },
  { slug: 'repetitioner', nameSv: 'Repetitioner', nameEn: 'Rehearsals' },
  { slug: 'studio', nameSv: 'Studio', nameEn: 'Studio' },
  { slug: 'ovrigt', nameSv: 'Övrigt', nameEn: 'Other' },
] as const

export const VIDEO_SUGGESTED_CATEGORIES = [
  { slug: 'live', nameSv: 'Live', nameEn: 'Live' },
  { slug: 'musikvideor', nameSv: 'Musikvideor', nameEn: 'Music videos' },
  { slug: 'backstage', nameSv: 'Backstage', nameEn: 'Backstage' },
  { slug: 'repetitioner', nameSv: 'Repetitioner', nameEn: 'Rehearsals' },
  { slug: 'intervjuer', nameSv: 'Intervjuer', nameEn: 'Interviews' },
  { slug: 'ovrigt', nameSv: 'Övrigt', nameEn: 'Other' },
] as const

export function normalizeCategorySlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/å|ä/g, 'a')
    .replace(/ö/g, 'o')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

export function validateCategoryInput(input: {
  nameSv?: unknown
  nameEn?: unknown
  slug?: unknown
  sortOrder?: unknown
}): { nameSv: string; nameEn: string; slug: string; sortOrder?: number } {
  const nameSv = typeof input.nameSv === 'string' ? input.nameSv.trim() : ''
  const nameEn = typeof input.nameEn === 'string' ? input.nameEn.trim() : ''

  if (!nameSv || nameSv.length > 60) {
    throw new ContentBadRequestError('Svenskt kategorinamn krävs (1–60 tecken).')
  }
  if (!nameEn || nameEn.length > 60) {
    throw new ContentBadRequestError('Engelskt kategorinamn krävs (1–60 tecken).')
  }

  const rawSlug = typeof input.slug === 'string' && input.slug.trim() ? input.slug : nameSv
  const slug = normalizeCategorySlug(rawSlug)
  if (!slug) {
    throw new ContentBadRequestError('Kunde inte skapa en giltig kategori-slug.')
  }

  let sortOrder: number | undefined
  if (input.sortOrder !== undefined && input.sortOrder !== null && input.sortOrder !== '') {
    const parsed = Number(input.sortOrder)
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 9999) {
      throw new ContentBadRequestError('Sorteringsordning måste vara ett heltal (0–9999).')
    }
    sortOrder = parsed
  }

  return { nameSv, nameEn, slug, sortOrder }
}

export async function listGalleryCategories(dbInstance: typeof defaultDb): Promise<CategoryRecord[]> {
  return await dbInstance
    .select()
    .from(galleryCategories)
    .orderBy(asc(galleryCategories.sortOrder), asc(galleryCategories.nameSv))
}

export async function listGalleryCategoriesWithCounts(
  dbInstance: typeof defaultDb,
): Promise<CategoryWithCount[]> {
  const [cats, counts] = await Promise.all([
    listGalleryCategories(dbInstance),
    dbInstance
      .select({
        subcategoryId: galleryItems.subcategoryId,
        count: sql<number>`count(*)`,
      })
      .from(galleryItems)
      .where(ne(galleryItems.category, 'fan_central'))
      .groupBy(galleryItems.subcategoryId),
  ])

  const countMap = new Map<string, number>()
  for (const row of counts) {
    if (row.subcategoryId) {
      countMap.set(row.subcategoryId, Number(row.count) || 0)
    }
  }

  return cats.map((cat) => ({
    ...cat,
    itemCount: countMap.get(cat.id) ?? 0,
  }))
}

export async function assertValidGallerySubcategoryId(
  tx: DrizzleExecutor,
  subcategoryId: string | null | undefined,
): Promise<string | null> {
  if (subcategoryId === null || subcategoryId === undefined || subcategoryId === '') {
    return null
  }
  const trimmed = String(subcategoryId).trim()
  if (!trimmed) return null

  const [existing] = await tx
    .select({ id: galleryCategories.id })
    .from(galleryCategories)
    .where(eq(galleryCategories.id, trimmed))
    .limit(1)

  if (!existing) {
    throw new ContentBadRequestError('Vald underkategori finns inte längre. Ladda om och försök igen.')
  }
  return existing.id
}

export async function saveGalleryCategory(
  dbInstance: typeof defaultDb,
  input: SaveCategoryInput,
  clock: () => Date = () => new Date(),
): Promise<{ category: CategoryRecord; updated: boolean }> {
  const validated = validateCategoryInput(input)
  const parsedExpected = parseExpectedUpdatedAtStrict(input.expectedUpdatedAt)
  const isUpdate = Boolean(input.id)
  const id = input.id ? String(input.id) : `gcat-${nanoid(8)}`
  let savedCategory!: CategoryRecord

  await dbInstance.transaction(async (tx) => {
    // Check duplicate slug or case-insensitive nameSv/nameEn
    const allExisting = await tx.select().from(galleryCategories)
    const lowerSv = validated.nameSv.toLowerCase()
    const lowerEn = validated.nameEn.toLowerCase()

    for (const row of allExisting) {
      if (isUpdate && row.id === id) continue
      if (row.slug === validated.slug) {
        throw new ContentConflictError(`En kategori med slugen "${validated.slug}" finns redan.`)
      }
      if (row.nameSv.toLowerCase() === lowerSv) {
        throw new ContentConflictError(`En kategori med det svenska namnet "${validated.nameSv}" finns redan.`)
      }
      if (row.nameEn.toLowerCase() === lowerEn) {
        throw new ContentConflictError(`En kategori med det engelska namnet "${validated.nameEn}" finns redan.`)
      }
    }

    if (isUpdate) {
      const existing = allExisting.find((r) => r.id === id)
      if (!existing) {
        throw new ContentNotFoundError('Kategorin hittades inte.')
      }

      if (parsedExpected.mode === 'expected' && existing.updatedAt.getTime() !== parsedExpected.timestampMs) {
        throw new ContentConflictError(
          'Kategorin har uppdaterats av en annan administratör. Ladda om och försök igen.',
          existing.updatedAt.toISOString(),
        )
      }

      const nextUpdatedAt = computeNextUpdatedAt(existing.updatedAt, clock().getTime())
      const nextSortOrder = validated.sortOrder ?? existing.sortOrder

      const whereClause =
        parsedExpected.mode === 'expected'
          ? and(eq(galleryCategories.id, id), eq(galleryCategories.updatedAt, parsedExpected.date))
          : eq(galleryCategories.id, id)

      const updatedRows = await tx
        .update(galleryCategories)
        .set({
          slug: validated.slug,
          nameSv: validated.nameSv,
          nameEn: validated.nameEn,
          sortOrder: nextSortOrder,
          updatedAt: nextUpdatedAt,
        })
        .where(whereClause)
        .returning()

      if (updatedRows.length === 0) {
        throw new ContentConflictError(
          'Kategorin har uppdaterats av en annan administratör. Ladda om och försök igen.',
        )
      }
      savedCategory = updatedRows[0]!
    } else {
      const maxSort = allExisting.reduce((max, r) => Math.max(max, r.sortOrder), -1)
      const now = clock()
      const nextSortOrder = validated.sortOrder ?? maxSort + 1
      const insertedRows = await tx
        .insert(galleryCategories)
        .values({
          id,
          slug: validated.slug,
          nameSv: validated.nameSv,
          nameEn: validated.nameEn,
          sortOrder: nextSortOrder,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      savedCategory = insertedRows[0]!
    }
  })

  return { category: savedCategory, updated: isUpdate }
}

export async function reorderGalleryCategories(
  dbInstance: typeof defaultDb,
  orderedIds: unknown,
  clock: () => Date = () => new Date(),
  expectedVersions?: Record<string, unknown> | null,
): Promise<CategoryRecord[]> {
  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    throw new ContentBadRequestError('En giltig lista med kategori-ID:n krävs.')
  }

  const normalizedIds = orderedIds.map((id) => String(id).trim()).filter(Boolean)
  if (normalizedIds.length !== orderedIds.length || new Set(normalizedIds).size !== normalizedIds.length) {
    throw new ContentBadRequestError('Ogiltig eller duplicerad kategoriordning.')
  }

  const hasExpectedVersions = Boolean(expectedVersions && typeof expectedVersions === 'object' && !Array.isArray(expectedVersions))
  const parsedExpectedById = new Map<string, Date>()
  if (hasExpectedVersions) {
    for (const [catId, rawVersion] of Object.entries(expectedVersions as Record<string, unknown>)) {
      const parsed = parseExpectedUpdatedAtStrict(rawVersion)
      if (parsed.mode === 'expected') {
        parsedExpectedById.set(catId, parsed.date)
      }
    }
  }

  await dbInstance.transaction(async (tx) => {
    const existing = await tx.select().from(galleryCategories)
    const existingById = new Map(existing.map((r) => [r.id, r]))

    for (const id of normalizedIds) {
      if (!existingById.has(id)) {
        throw new ContentNotFoundError(`Kategorin "${id}" finns inte längre.`)
      }
    }

    if (hasExpectedVersions) {
      if (existing.length !== normalizedIds.length || parsedExpectedById.size !== existing.length) {
        throw new ContentConflictError(
          'Kategorilistan har ändrats av en annan administratör. Ladda om sidan och försök igen.',
        )
      }
      for (const row of existing) {
        const expectedDate = parsedExpectedById.get(row.id)
        if (!expectedDate || row.updatedAt.getTime() !== expectedDate.getTime()) {
          throw new ContentConflictError(
            'Kategoriordningen har ändrats av en annan administratör. Ladda om sidan och försök igen.',
            row.updatedAt.toISOString(),
          )
        }
      }
    }

    const baseNow = clock().getTime()
    for (let i = 0; i < normalizedIds.length; i += 1) {
      const id = normalizedIds[i]!
      const prev = existingById.get(id)!
      const nextUpdatedAt = computeNextUpdatedAt(prev.updatedAt, baseNow)
      const expectedDate = parsedExpectedById.get(id)
      const whereClause = expectedDate
        ? and(eq(galleryCategories.id, id), eq(galleryCategories.updatedAt, expectedDate))
        : eq(galleryCategories.id, id)

      const updatedRows = await tx
        .update(galleryCategories)
        .set({ sortOrder: i, updatedAt: nextUpdatedAt })
        .where(whereClause)
        .returning({ id: galleryCategories.id })

      if (updatedRows.length === 0) {
        throw new ContentConflictError(
          'Kategoriordningen har ändrats av en annan administratör. Ladda om sidan och försök igen.',
        )
      }
    }
  })

  return await listGalleryCategories(dbInstance)
}

export async function deleteGalleryCategorySafely(
  dbInstance: typeof defaultDb,
  id: string,
  clock: () => Date = () => new Date(),
  expectedUpdatedAt?: unknown,
): Promise<{ deleted: boolean; clearedItemCount: number }> {
  const trimmedId = id.trim()
  if (!trimmedId) {
    throw new ContentBadRequestError('Kategori-ID krävs.')
  }

  const parsedExpected = parseExpectedUpdatedAtStrict(expectedUpdatedAt)

  let deleted = false
  let clearedItemCount = 0

  await dbInstance.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(galleryCategories)
      .where(eq(galleryCategories.id, trimmedId))
      .limit(1)

    if (!existing) {
      return
    }

    if (parsedExpected.mode === 'expected' && existing.updatedAt.getTime() !== parsedExpected.timestampMs) {
      throw new ContentConflictError(
        'Kategorin har ändrats av en annan administratör sedan dialogen öppnades. Ladda om och kontrollera innan du tar bort den.',
        existing.updatedAt.toISOString(),
      )
    }

    const now = clock()
    // Explicitly clear references on gallery_items inside the same transaction
    // so photographs are ALWAYS preserved (even if foreign_keys pragma is off)
    const cleared = await tx
      .update(galleryItems)
      .set({ subcategoryId: null, updatedAt: now })
      .where(eq(galleryItems.subcategoryId, trimmedId))
      .returning({ id: galleryItems.id })
    clearedItemCount = cleared.length

    const whereClause =
      parsedExpected.mode === 'expected'
        ? and(eq(galleryCategories.id, trimmedId), eq(galleryCategories.updatedAt, parsedExpected.date))
        : eq(galleryCategories.id, trimmedId)

    const removed = await tx
      .delete(galleryCategories)
      .where(whereClause)
      .returning({ id: galleryCategories.id })

    if (removed.length === 0) {
      throw new ContentConflictError(
        'Kategorin har ändrats av en annan administratör sedan dialogen öppnades. Ladda om och kontrollera innan du tar bort den.',
      )
    }
    deleted = true
  })

  return { deleted, clearedItemCount }
}

// =========================================================================
// VIDEO CATEGORIES
// =========================================================================

export async function listVideoCategories(dbInstance: typeof defaultDb): Promise<CategoryRecord[]> {
  return await dbInstance
    .select()
    .from(videoCategories)
    .orderBy(asc(videoCategories.sortOrder), asc(videoCategories.nameSv))
}

export async function listVideoCategoriesWithCounts(
  dbInstance: typeof defaultDb,
): Promise<CategoryWithCount[]> {
  const [cats, counts] = await Promise.all([
    listVideoCategories(dbInstance),
    dbInstance
      .select({
        categoryId: videos.categoryId,
        count: sql<number>`count(*)`,
      })
      .from(videos)
      .groupBy(videos.categoryId),
  ])

  const countMap = new Map<string, number>()
  for (const row of counts) {
    if (row.categoryId) {
      countMap.set(row.categoryId, Number(row.count) || 0)
    }
  }

  return cats.map((cat) => ({
    ...cat,
    itemCount: countMap.get(cat.id) ?? 0,
  }))
}

export async function saveVideoCategory(
  dbInstance: typeof defaultDb,
  input: SaveCategoryInput,
  clock: () => Date = () => new Date(),
): Promise<{ category: CategoryRecord; updated: boolean }> {
  const validated = validateCategoryInput(input)
  const parsedExpected = parseExpectedUpdatedAtStrict(input.expectedUpdatedAt)
  const isUpdate = Boolean(input.id)
  const id = input.id ? String(input.id) : `vcat-${nanoid(8)}`
  let savedCategory!: CategoryRecord

  await dbInstance.transaction(async (tx) => {
    const allExisting = await tx.select().from(videoCategories)
    const lowerSv = validated.nameSv.toLowerCase()
    const lowerEn = validated.nameEn.toLowerCase()

    for (const row of allExisting) {
      if (isUpdate && row.id === id) continue
      if (row.slug === validated.slug) {
        throw new ContentConflictError(`En videokategori med slugen "${validated.slug}" finns redan.`)
      }
      if (row.nameSv.toLowerCase() === lowerSv) {
        throw new ContentConflictError(`En videokategori med det svenska namnet "${validated.nameSv}" finns redan.`)
      }
      if (row.nameEn.toLowerCase() === lowerEn) {
        throw new ContentConflictError(`En videokategori med det engelska namnet "${validated.nameEn}" finns redan.`)
      }
    }

    if (isUpdate) {
      const existing = allExisting.find((r) => r.id === id)
      if (!existing) {
        throw new ContentNotFoundError('Videokategorin hittades inte.')
      }

      if (parsedExpected.mode === 'expected' && existing.updatedAt.getTime() !== parsedExpected.timestampMs) {
        throw new ContentConflictError(
          'Videokategorin har uppdaterats av en annan administratör. Ladda om och försök igen.',
          existing.updatedAt.toISOString(),
        )
      }

      const nextUpdatedAt = computeNextUpdatedAt(existing.updatedAt, clock().getTime())
      const nextSortOrder = validated.sortOrder ?? existing.sortOrder

      const whereClause =
        parsedExpected.mode === 'expected'
          ? and(eq(videoCategories.id, id), eq(videoCategories.updatedAt, parsedExpected.date))
          : eq(videoCategories.id, id)

      const updatedRows = await tx
        .update(videoCategories)
        .set({
          slug: validated.slug,
          nameSv: validated.nameSv,
          nameEn: validated.nameEn,
          sortOrder: nextSortOrder,
          updatedAt: nextUpdatedAt,
        })
        .where(whereClause)
        .returning()

      if (updatedRows.length === 0) {
        throw new ContentConflictError(
          'Videokategorin har uppdaterats av en annan administratör. Ladda om och försök igen.',
        )
      }
      savedCategory = updatedRows[0]!
    } else {
      const maxSort = allExisting.reduce((max, r) => Math.max(max, r.sortOrder), -1)
      const now = clock()
      const nextSortOrder = validated.sortOrder ?? maxSort + 1
      const insertedRows = await tx
        .insert(videoCategories)
        .values({
          id,
          slug: validated.slug,
          nameSv: validated.nameSv,
          nameEn: validated.nameEn,
          sortOrder: nextSortOrder,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      savedCategory = insertedRows[0]!
    }
  })

  return { category: savedCategory, updated: isUpdate }
}

export async function reorderVideoCategories(
  dbInstance: typeof defaultDb,
  orderedIds: unknown,
  clock: () => Date = () => new Date(),
  expectedVersions?: Record<string, unknown> | null,
): Promise<CategoryRecord[]> {
  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    throw new ContentBadRequestError('En giltig lista med kategori-ID:n krävs.')
  }

  const normalizedIds = orderedIds.map((id) => String(id).trim()).filter(Boolean)
  if (normalizedIds.length !== orderedIds.length || new Set(normalizedIds).size !== normalizedIds.length) {
    throw new ContentBadRequestError('Ogiltig eller duplicerad kategoriordning.')
  }

  const hasExpectedVersions = Boolean(expectedVersions && typeof expectedVersions === 'object' && !Array.isArray(expectedVersions))
  const parsedExpectedById = new Map<string, Date>()
  if (hasExpectedVersions) {
    for (const [catId, rawVersion] of Object.entries(expectedVersions as Record<string, unknown>)) {
      const parsed = parseExpectedUpdatedAtStrict(rawVersion)
      if (parsed.mode === 'expected') {
        parsedExpectedById.set(catId, parsed.date)
      }
    }
  }

  await dbInstance.transaction(async (tx) => {
    const existing = await tx.select().from(videoCategories)
    const existingById = new Map(existing.map((r) => [r.id, r]))

    for (const id of normalizedIds) {
      if (!existingById.has(id)) {
        throw new ContentNotFoundError(`Videokategorin "${id}" finns inte längre.`)
      }
    }

    if (hasExpectedVersions) {
      if (existing.length !== normalizedIds.length || parsedExpectedById.size !== existing.length) {
        throw new ContentConflictError(
          'Videokategorilistan har ändrats av en annan administratör. Ladda om sidan och försök igen.',
        )
      }
      for (const row of existing) {
        const expectedDate = parsedExpectedById.get(row.id)
        if (!expectedDate || row.updatedAt.getTime() !== expectedDate.getTime()) {
          throw new ContentConflictError(
            'Kategoriordningen har ändrats av en annan administratör. Ladda om sidan och försök igen.',
            row.updatedAt.toISOString(),
          )
        }
      }
    }

    const baseNow = clock().getTime()
    for (let i = 0; i < normalizedIds.length; i += 1) {
      const id = normalizedIds[i]!
      const prev = existingById.get(id)!
      const nextUpdatedAt = computeNextUpdatedAt(prev.updatedAt, baseNow)
      const expectedDate = parsedExpectedById.get(id)
      const whereClause = expectedDate
        ? and(eq(videoCategories.id, id), eq(videoCategories.updatedAt, expectedDate))
        : eq(videoCategories.id, id)

      const updatedRows = await tx
        .update(videoCategories)
        .set({ sortOrder: i, updatedAt: nextUpdatedAt })
        .where(whereClause)
        .returning({ id: videoCategories.id })

      if (updatedRows.length === 0) {
        throw new ContentConflictError(
          'Kategoriordningen har ändrats av en annan administratör. Ladda om sidan och försök igen.',
        )
      }
    }
  })

  return await listVideoCategories(dbInstance)
}

export async function deleteVideoCategorySafely(
  dbInstance: typeof defaultDb,
  id: string,
  clock: () => Date = () => new Date(),
  expectedUpdatedAt?: unknown,
): Promise<{ deleted: boolean; clearedItemCount: number }> {
  const trimmedId = id.trim()
  if (!trimmedId) {
    throw new ContentBadRequestError('Kategori-ID krävs.')
  }

  const parsedExpected = parseExpectedUpdatedAtStrict(expectedUpdatedAt)

  let deleted = false
  let clearedItemCount = 0

  await dbInstance.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(videoCategories)
      .where(eq(videoCategories.id, trimmedId))
      .limit(1)

    if (!existing) {
      return
    }

    if (parsedExpected.mode === 'expected' && existing.updatedAt.getTime() !== parsedExpected.timestampMs) {
      throw new ContentConflictError(
        'Videokategorin har ändrats av en annan administratör sedan dialogen öppnades. Ladda om och kontrollera innan du tar bort den.',
        existing.updatedAt.toISOString(),
      )
    }

    const now = clock()
    const cleared = await tx
      .update(videos)
      .set({ categoryId: null, updatedAt: now })
      .where(eq(videos.categoryId, trimmedId))
      .returning({ id: videos.id })
    clearedItemCount = cleared.length

    const whereClause =
      parsedExpected.mode === 'expected'
        ? and(eq(videoCategories.id, trimmedId), eq(videoCategories.updatedAt, parsedExpected.date))
        : eq(videoCategories.id, trimmedId)

    const removed = await tx
      .delete(videoCategories)
      .where(whereClause)
      .returning({ id: videoCategories.id })

    if (removed.length === 0) {
      throw new ContentConflictError(
        'Videokategorin har ändrats av en annan administratör sedan dialogen öppnades. Ladda om och kontrollera innan du tar bort den.',
      )
    }
    deleted = true
  })

  return { deleted, clearedItemCount }
}
