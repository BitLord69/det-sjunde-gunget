import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import {
  GigConflictError,
  parseAndValidateSetlistInput,
  saveGigWithSetlist,
  SetlistValidationError,
} from '../../utils/gigSetlist'
import { publishToSocialMedia } from '../../utils/social'
import { isPermanentMediaReference } from '../../utils/imageIntegrity'
import { InvalidConcurrencyTokenError } from '../../utils/optimisticConcurrency'
import { isSafeAssetOrHttpUrl } from '../../utils/url-validation'

const ALLOWED_GIG_STATUSES = new Set(['upcoming', 'sold_out', 'free', 'cancelled', 'completed'] as const)
type GigStatus = 'upcoming' | 'sold_out' | 'free' | 'cancelled' | 'completed'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = (await readBody(event)) as Record<string, unknown>

  if (!body || typeof body !== 'object') {
    throw createError({ statusCode: 400, message: 'Ogiltig förfrågan.' })
  }

  const venue = typeof body.venue === 'string' ? body.venue.trim() : ''
  const city = typeof body.city === 'string' ? body.city.trim() : ''
  const rawDate = body.date

  if (!venue || !city || !rawDate) {
    throw createError({ statusCode: 400, message: 'Spelplats, stad och datum krävs.' })
  }

  const gigDate = new Date(String(rawDate))
  if (Number.isNaN(gigDate.getTime())) {
    throw createError({ statusCode: 400, message: 'Ogiltigt datumformat för spelningen.' })
  }

  if (body.ticketUrl && typeof body.ticketUrl === 'string' && !isSafeAssetOrHttpUrl(body.ticketUrl, false)) {
    throw createError({ statusCode: 400, message: 'Ogiltig biljett-URL (måste börja med http:// eller https://).' })
  }
  if (body.posterUrl && typeof body.posterUrl === 'string' && !isPermanentMediaReference(body.posterUrl)) {
    throw createError({ statusCode: 400, message: 'Ogiltig affisch-URL.' })
  }

  const rawStatus = typeof body.status === 'string' ? body.status : 'upcoming'
  const hasIsFree = Object.prototype.hasOwnProperty.call(body, 'isFree') && body.isFree !== undefined
  if (hasIsFree && typeof body.isFree !== 'boolean') {
    throw createError({ statusCode: 400, message: 'Ogiltigt värde för isFree (måste vara true eller false).' })
  }
  const isFree = (hasIsFree ? (body.isFree as boolean) : false) || rawStatus === 'free'
  const status: GigStatus = ALLOWED_GIG_STATUSES.has(rawStatus as GigStatus) ? (rawStatus as GigStatus) : 'upcoming'

  let parsedSetlist
  try {
    parsedSetlist = parseAndValidateSetlistInput(body)
  } catch (err: unknown) {
    if (err instanceof SetlistValidationError) {
      throw createError({ statusCode: err.statusCode, message: err.message })
    }
    throw err
  }

  let saved: { id: string; updatedAt: Date }
  try {
    saved = await saveGigWithSetlist(db, {
      id: typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined,
      venue,
      city,
      date: gigDate,
      ticketUrl: typeof body.ticketUrl === 'string' ? body.ticketUrl.trim() || null : null,
      status,
      isFree,
      hasIsFree,
      notesSv: typeof body.notesSv === 'string' ? body.notesSv || null : null,
      notesEn: typeof body.notesEn === 'string' ? body.notesEn || null : null,
      posterUrl: typeof body.posterUrl === 'string' ? body.posterUrl || null : null,
      hasPosterUrl: Object.prototype.hasOwnProperty.call(body, 'posterUrl') && body.posterUrl !== undefined,
      expectedUpdatedAt: body.expectedUpdatedAt,
      parsedSetlist,
    })
  } catch (err: unknown) {
    if (err instanceof SetlistValidationError || err instanceof GigConflictError || err instanceof InvalidConcurrencyTokenError) {
      throw createError({ statusCode: err.statusCode, message: err.message })
    }
    throw err
  }

  // Cross-post to Facebook & Instagram strictly AFTER the DB transaction commits
  let socialResult = null
  if (body.postToSocials) {
    socialResult = await publishToSocialMedia({
      type: 'gig',
      title: `Spelning på ${venue}, ${city}`,
      venue,
      city,
      date: gigDate,
      ticketUrl: typeof body.ticketUrl === 'string' ? body.ticketUrl : undefined,
      notes: typeof body.notesSv === 'string' ? body.notesSv : undefined,
      hashtags: Array.isArray(body.hashtags) ? (body.hashtags as string[]) : undefined,
    })
  }

  return {
    success: true,
    id: saved.id,
    updatedAt: saved.updatedAt.toISOString(),
    saved: true,
    social: socialResult,
  }
})
