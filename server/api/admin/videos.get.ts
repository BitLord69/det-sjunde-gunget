import { asc, desc } from 'drizzle-orm'
import { db } from '../../db/client'
import { videos } from '../../db/schema'
import { requireAdminAuth } from '../../utils/auth'
import { maskExpiredVideoStats } from '../../utils/youtubeStatsSync'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)

  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  const rows = await db
    .select()
    .from(videos)
    .orderBy(asc(videos.sortOrder), desc(videos.publishedAt), desc(videos.createdAt))

  const nowMs = Date.now()
  return rows.map((row) => maskExpiredVideoStats(row, nowMs))
})
