import { and, eq } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import type { db as defaultDb } from '../db/client'
import { gigs, gigSetlistItems, songs } from '../db/schema'
import { buildGigMediaSlots } from './media/references'
import { syncMediaSlotsIfReady, type ClockFn, type DrizzleExecutor } from './media/registry'
import {
  computeNextUpdatedAt,
  parseExpectedUpdatedAtStrict,
} from './optimisticConcurrency'

const MAX_SETLIST_ITEMS = 300
const MAX_TITLE_LENGTH = 200
const MAX_ARTIST_LENGTH = 200
const MAX_SET_NAME_LENGTH = 80
const MAX_NOTES_LENGTH = 500

const setlistItemSchema = z
  .object({
    id: z.string().max(120).optional().nullable(),
    title: z.string().max(MAX_TITLE_LENGTH).optional().nullable(),
    name: z.string().max(MAX_TITLE_LENGTH).optional().nullable(),
    songId: z.string().max(120).optional().nullable(),
    artist: z.string().max(MAX_ARTIST_LENGTH).optional().nullable(),
    originalArtist: z.string().max(MAX_ARTIST_LENGTH).optional().nullable(),
    isOriginal: z.union([z.boolean(), z.number().int().min(0).max(1)]).optional().nullable(),
    setName: z.string().max(MAX_SET_NAME_LENGTH).optional().nullable(),
    set: z.string().max(MAX_SET_NAME_LENGTH).optional().nullable(),
    notes: z.string().max(MAX_NOTES_LENGTH).optional().nullable(),
    sortOrder: z.number().finite().int().min(0).max(10_000).optional().nullable(),
  })
  .passthrough()
  .refine(
    (item) => {
      const resolvedTitle = (item.title ?? item.name ?? '').trim()
      return resolvedTitle.length > 0
    },
    { message: 'Varje låt i setlisten måste ha en titel.' },
  )

const setlistArraySchema = z
  .array(setlistItemSchema)
  .max(MAX_SETLIST_ITEMS, `Setlisten får innehålla högst ${MAX_SETLIST_ITEMS} låtar.`)

export interface NormalizedSetlistItem {
  title: string
  songId: string | null
  artist: string | null
  isOriginal: boolean
  setName: string
  notes: string | null
  sortOrder: number
}

export type ParsedSetlistResult =
  | { mode: 'omit' }
  | { mode: 'replace'; items: NormalizedSetlistItem[]; setlistJson: string | null }

export class SetlistValidationError extends Error {
  statusCode = 400
  constructor(message: string) {
    super(message)
    this.name = 'SetlistValidationError'
  }
}

export class GigConflictError extends Error {
  statusCode = 409
  constructor(message: string) {
    super(message)
    this.name = 'GigConflictError'
  }
}

/**
 * Validates and normalizes incoming setlist payload.
 * - Omitted (`setlistItems` and `setlist` both absent / undefined): `{ mode: 'omit' }` (preserves existing setlist on update).
 * - Explicit `null`, `""`, `[]`, or `'[]'`: `{ mode: 'replace', items: [], setlistJson: null }` (explicitly clears setlist).
 * - Valid JSON string array or array of objects: validates structure and returns normalized items.
 * - Malformed JSON, wrong data type, or invalid items: throws `SetlistValidationError` (400).
 */
export function parseAndValidateSetlistInput(body: Record<string, unknown>): ParsedSetlistResult {
  const hasSetlistItems = Object.prototype.hasOwnProperty.call(body, 'setlistItems') && body.setlistItems !== undefined
  const hasSetlist = Object.prototype.hasOwnProperty.call(body, 'setlist') && body.setlist !== undefined

  if (!hasSetlistItems && !hasSetlist) {
    return { mode: 'omit' }
  }

  const rawSetlist = hasSetlistItems ? body.setlistItems : body.setlist

  if (rawSetlist === null || rawSetlist === '') {
    return { mode: 'replace', items: [], setlistJson: null }
  }

  let candidate: unknown = rawSetlist
  if (typeof rawSetlist === 'string') {
    const trimmed = rawSetlist.trim()
    if (trimmed === '') {
      return { mode: 'replace', items: [], setlistJson: null }
    }
    try {
      candidate = JSON.parse(trimmed)
    } catch {
      throw new SetlistValidationError('Ogiltigt setlist-format (trasig JSON). Befintlig setlist ändrades inte.')
    }
  }

  if (!Array.isArray(candidate)) {
    throw new SetlistValidationError('Setlisten måste skickas som en lista med låtar.')
  }

  const parsed = setlistArraySchema.safeParse(candidate)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    const pathPrefix =
      firstIssue && firstIssue.path.length > 0 && typeof firstIssue.path[0] === 'number'
        ? `Rad ${firstIssue.path[0] + 1}: `
        : ''
    throw new SetlistValidationError(
      `Ogiltig setlistdata. ${pathPrefix}${firstIssue?.message || 'Kontrollera låtlistan och försök igen.'}`,
    )
  }

  const items: NormalizedSetlistItem[] = parsed.data.map((item, idx) => {
    const title = (item.title ?? item.name ?? '').trim()
    const artistRaw = (item.artist ?? item.originalArtist ?? '').trim()
    const setNameRaw = (item.setName ?? item.set ?? 'Set 1').trim()
    const notesRaw = (item.notes ?? '').trim()
    const songIdRaw = typeof item.songId === 'string' ? item.songId.trim() : ''

    return {
      title,
      songId: songIdRaw || null,
      artist: artistRaw || null,
      isOriginal: Boolean(item.isOriginal),
      setName: setNameRaw || 'Set 1',
      notes: notesRaw || null,
      sortOrder: typeof item.sortOrder === 'number' ? item.sortOrder : idx,
    }
  })

  return {
    mode: 'replace',
    items,
    setlistJson: items.length > 0 ? JSON.stringify(items) : null,
  }
}

export interface SaveGigInput {
  id?: string
  venue: string
  city: string
  date: Date
  ticketUrl?: string | null
  status?: 'upcoming' | 'sold_out' | 'free' | 'cancelled' | 'completed'
  isFree?: boolean
  hasIsFree?: boolean
  notesSv?: string | null
  notesEn?: string | null
  posterUrl?: string | null
  hasPosterUrl?: boolean
  expectedUpdatedAt?: unknown
  parsedSetlist: ParsedSetlistResult
}

export interface SaveGigOptions {
  clock?: ClockFn
  env?: NodeJS.ProcessEnv
  afterParentWrite?: (tx: DrizzleExecutor) => Promise<void>
}

export async function saveGigWithSetlist(
  dbInstance: typeof defaultDb,
  input: SaveGigInput,
  options: SaveGigOptions = {},
): Promise<{ id: string; updatedAt: Date }> {
  const clock = options.clock ?? (() => new Date())
  const env = options.env ?? process.env
  const id = input.id || `gig-${nanoid(8)}`
  const now = clock()

  let savedUpdatedAt = now

  await dbInstance.transaction(async (tx) => {
    if (input.id) {
      const existingRows = await tx
        .select({ id: gigs.id, updatedAt: gigs.updatedAt })
        .from(gigs)
        .where(eq(gigs.id, input.id))
        .limit(1)

      const existing = existingRows[0]
      if (!existing) {
        throw new SetlistValidationError('Spelningen kunde inte hittas.')
      }

      savedUpdatedAt = computeNextUpdatedAt(existing.updatedAt, clock().getTime())

      const normalizedStatus: 'upcoming' | 'sold_out' | 'cancelled' | 'completed' =
        input.status === 'free'
          ? (input.date.getTime() < clock().getTime() - 24 * 60 * 60 * 1000 ? 'completed' : 'upcoming')
          : (input.status || 'upcoming')

      const updateValues: Partial<typeof gigs.$inferInsert> = {
        venue: input.venue,
        city: input.city,
        date: input.date,
        ticketUrl: input.ticketUrl || null,
        status: normalizedStatus,
        notesSv: input.notesSv || null,
        notesEn: input.notesEn || null,
        updatedAt: savedUpdatedAt,
      }
      if (input.status === 'free') {
        updateValues.isFree = true
      } else if (input.hasIsFree !== false) {
        updateValues.isFree = Boolean(input.isFree)
      }
      if (input.hasPosterUrl) {
        updateValues.posterUrl = input.posterUrl || null
      }
      if (input.parsedSetlist.mode === 'replace') {
        updateValues.setlist = input.parsedSetlist.setlistJson
      }

      const parsedExpected = parseExpectedUpdatedAtStrict(input.expectedUpdatedAt)
      if (parsedExpected.mode === 'expected') {
        const updatedRows = await tx
          .update(gigs)
          .set(updateValues)
          .where(and(eq(gigs.id, input.id), eq(gigs.updatedAt, parsedExpected.date)))
          .returning({ id: gigs.id })

        if (updatedRows.length === 0) {
          throw new GigConflictError(
            'En annan administratör har uppdaterat spelningen. Dina ändringar finns kvar.',
          )
        }
      } else {
        const updatedRows = await tx
          .update(gigs)
          .set(updateValues)
          .where(eq(gigs.id, input.id))
          .returning({ id: gigs.id })
        if (updatedRows.length === 0) {
          throw new SetlistValidationError('Spelningen kunde inte hittas.')
        }
      }
    } else {
      const normalizedIsFree = Boolean(input.isFree || input.status === 'free')
      const normalizedStatus: 'upcoming' | 'sold_out' | 'cancelled' | 'completed' =
        input.status === 'free'
          ? (input.date.getTime() < clock().getTime() - 24 * 60 * 60 * 1000 ? 'completed' : 'upcoming')
          : (input.status || 'upcoming')

      await tx.insert(gigs).values({
        id,
        venue: input.venue,
        city: input.city,
        date: input.date,
        ticketUrl: input.ticketUrl || null,
        status: normalizedStatus,
        isFree: normalizedIsFree,
        notesSv: input.notesSv || null,
        notesEn: input.notesEn || null,
        posterUrl: input.posterUrl || null,
        setlist: input.parsedSetlist.mode === 'replace' ? input.parsedSetlist.setlistJson : null,
        createdAt: savedUpdatedAt,
        updatedAt: savedUpdatedAt,
      })
    }

    if (input.parsedSetlist.mode === 'replace') {
      await tx.delete(gigSetlistItems).where(eq(gigSetlistItems.gigId, id))

      if (input.parsedSetlist.items.length > 0) {
        const allSongs = await tx.select({ id: songs.id, title: songs.title }).from(songs)
        const validSongIds = new Set<string>()
        const songByTitle = new Map<string, string>()

        for (const s of allSongs) {
          validSongIds.add(s.id)
          if (s.title) songByTitle.set(s.title.toLowerCase().trim(), s.id)
        }

        const rowsToInsert = input.parsedSetlist.items.map((item, idx) => {
          const resolvedSongId =
            item.songId && validSongIds.has(item.songId)
              ? item.songId
              : (songByTitle.get(item.title.toLowerCase().trim()) || null)

          return {
            id: `gsi-${nanoid(8)}`,
            gigId: id,
            songId: resolvedSongId,
            title: item.title,
            artist: item.artist,
            isOriginal: item.isOriginal,
            setName: item.setName,
            notes: item.notes,
            sortOrder: item.sortOrder ?? idx,
            createdAt: now,
            updatedAt: now,
          }
        })

        await tx.insert(gigSetlistItems).values(rowsToInsert)
      }
    }

    if (options.afterParentWrite) {
      await options.afterParentWrite(tx)
    }

    const gigSlots = buildGigMediaSlots(
      {
        id,
        posterUrl: input.posterUrl || null,
        notesSv: input.notesSv || null,
        notesEn: input.notesEn || null,
      },
      {
        includePoster: Boolean(input.hasPosterUrl || !input.id),
        includeNotes: true,
      },
    )
    await syncMediaSlotsIfReady(tx, gigSlots, clock, env)
  })

  return { id, updatedAt: savedUpdatedAt }
}
