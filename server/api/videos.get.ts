import { asc, desc, eq } from 'drizzle-orm'
import { db } from '../db/client'
import { videos } from '../db/schema'
import { getLinkedGigsByVideoMap } from '../utils/gigMediaLinks'
import { handlePublicRead } from '../utils/publicApi'
import { maskExpiredVideoStats } from '../utils/youtubeStatsSync'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'videos.get',
    async () => {
      const [rows, linkedGigsMap] = await Promise.all([
        db
          .select()
          .from(videos)
          .where(eq(videos.isActive, true))
          .orderBy(asc(videos.sortOrder), desc(videos.publishedAt), desc(videos.createdAt)),
        getLinkedGigsByVideoMap(db),
      ])
      const nowMs = Date.now()
      return rows.map((row) => ({
        ...maskExpiredVideoStats(row, nowMs),
        linkedGigs: linkedGigsMap.get(row.id) ?? [],
      }))
    },
    { errorMessage: 'Kunde inte hämta videor just nu. Försök igen om en stund.' },
  ),
)
