import { asc, desc } from 'drizzle-orm'
import { db } from '../../../db/client'
import { videoCategories, videos } from '../../../db/schema'
import { requireAdminAuth } from '../../../utils/auth'
import {
  getCachedYouTubeChannelStatistics,
  getYouTubeStatsSyncStatus,
  maskExpiredVideoStats,
} from '../../../utils/youtubeStatsSync'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate')

  const nowMs = Date.now()
  const [channel, syncState, videoRows, categoryRows] = await Promise.all([
    getCachedYouTubeChannelStatistics(db, nowMs),
    getYouTubeStatsSyncStatus(db, process.env, nowMs),
    db
      .select({
        id: videos.id,
        youtubeId: videos.youtubeId,
        categoryId: videos.categoryId,
        title: videos.title,
        url: videos.url,
        thumbnailUrl: videos.thumbnailUrl,
        publishedAt: videos.publishedAt,
        isActive: videos.isActive,
        sortOrder: videos.sortOrder,
        youtubeViewCount: videos.youtubeViewCount,
        youtubeLikeCount: videos.youtubeLikeCount,
        youtubeCommentCount: videos.youtubeCommentCount,
        youtubeStatsSyncedAt: videos.youtubeStatsSyncedAt,
      })
      .from(videos)
      .orderBy(asc(videos.sortOrder), desc(videos.publishedAt), desc(videos.createdAt)),
    db
      .select({
        id: videoCategories.id,
        slug: videoCategories.slug,
        nameSv: videoCategories.nameSv,
        nameEn: videoCategories.nameEn,
      })
      .from(videoCategories)
      .orderBy(asc(videoCategories.sortOrder), asc(videoCategories.nameSv)),
  ])

  return {
    channel,
    sync: syncState,
    categories: categoryRows,
    videos: videoRows.map((row) => maskExpiredVideoStats(row, nowMs)),
  }
})
