import { asc } from 'drizzle-orm'
import { db } from '../../db/client'
import { gigs } from '../../db/schema'
import { buildGigsCalendarFeed } from '../../utils/gigCalendarFeed'

export default defineEventHandler(async (event) => {
  const allGigs = await db
    .select({
      id: gigs.id,
      date: gigs.date,
      venue: gigs.venue,
      city: gigs.city,
      ticketUrl: gigs.ticketUrl,
      status: gigs.status,
      isFree: gigs.isFree,
      notesSv: gigs.notesSv,
      notesEn: gigs.notesEn,
      updatedAt: gigs.updatedAt,
    })
    .from(gigs)
    .orderBy(asc(gigs.date))

  const reqUrl = getRequestURL(event)
  const siteUrl = reqUrl.origin && !reqUrl.hostname.includes('127.0.0.1') && !reqUrl.hostname.includes('localhost')
    ? reqUrl.origin
    : 'https://www.sjundegunget.se'

  const ics = buildGigsCalendarFeed(allGigs, {
    siteUrl,
    now: new Date(),
  })

  setHeader(event, 'Content-Type', 'text/calendar; charset=utf-8')
  setHeader(event, 'Content-Disposition', 'inline; filename="det-7e-gunget-gigs.ics"')
  setHeader(event, 'Cache-Control', 'public, max-age=900, stale-while-revalidate=3600')
  setHeader(event, 'X-Content-Type-Options', 'nosniff')

  return ics
})
