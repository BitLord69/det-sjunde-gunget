import { asc, desc, eq } from 'drizzle-orm'
import { db } from '../db/client'
import { videos } from '../db/schema'
import { handlePublicRead } from '../utils/publicApi'
import { maskExpiredVideoStats } from '../utils/youtubeStatsSync'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'videos.get',
    async () => {
      const rows = await db
        .select()
        .from(videos)
        .where(eq(videos.isActive, true))
        .orderBy(asc(videos.sortOrder), desc(videos.publishedAt), desc(videos.createdAt))
      const nowMs = Date.now()
      return rows.map((row) => maskExpiredVideoStats(row, nowMs))
    },
    { errorMessage: 'Kunde inte hämta videor just nu. Försök igen om en stund.' },
  ),
)
