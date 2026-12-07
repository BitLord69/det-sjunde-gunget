import { and, desc, isNotNull, lte } from 'drizzle-orm'
import { db } from '../../db/client'
import { newsPosts } from '../../db/schema'

export default defineEventHandler(async (event) => {
  const hasAdminSession = Boolean(getCookie(event, 'gunget_session'))
  if (hasAdminSession) {
    setResponseHeader(event, 'Cache-Control', 'no-store')
  } else {
    setResponseHeader(event, 'Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=120')
  }
  const query = getQuery(event)
  const rawLimit = Number(query.limit)
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 50) : null

  const now = new Date()
  const baseQuery = db
    .select()
    .from(newsPosts)
    .where(and(isNotNull(newsPosts.publishedAt), lte(newsPosts.publishedAt, now)))
    .orderBy(desc(newsPosts.publishedAt), desc(newsPosts.createdAt))

  if (limit) {
    return await baseQuery.limit(limit)
  }

  return await baseQuery
})
