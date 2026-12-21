import { asc, desc } from 'drizzle-orm'
import { db } from '../../db/client'
import { videos } from '../../db/schema'
import { requireAdminAuth } from '../../utils/auth'
import { getLinkedGigsByVideoMap } from '../../utils/gigMediaLinks'
import { maskExpiredVideoStats } from '../../utils/youtubeStatsSync'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)

  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  const [rows, linkedGigsMap] = await Promise.all([
    db
      .select()
      .from(videos)
      .orderBy(asc(videos.sortOrder), desc(videos.publishedAt), desc(videos.createdAt)),
    getLinkedGigsByVideoMap(db),
  ])

  const nowMs = Date.now()
  return rows.map((row) => ({
    ...maskExpiredVideoStats(row, nowMs),
    linkedGigs: linkedGigsMap.get(row.id) ?? [],
  }))
})
