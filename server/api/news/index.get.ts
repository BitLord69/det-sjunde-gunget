import { and, desc, isNotNull, lte } from 'drizzle-orm'
import { db } from '../../db/client'
import { newsPosts } from '../../db/schema'
import { handlePublicRead } from '../../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'news.get',
    async () => {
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
    },
    {
      cacheControl: 'public, max-age=60, s-maxage=60, stale-while-revalidate=120',
      errorMessage: 'Kunde inte hämta nyheter just nu. Försök igen om en stund.',
    },
  ),
)
