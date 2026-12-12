import { asc, desc, eq } from 'drizzle-orm'
import { db } from '../db/client'
import { videos } from '../db/schema'
import { handlePublicRead } from '../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'videos.get',
    () =>
      db
        .select()
        .from(videos)
        .where(eq(videos.isActive, true))
        .orderBy(asc(videos.sortOrder), desc(videos.publishedAt), desc(videos.createdAt)),
    { errorMessage: 'Kunde inte hämta videor just nu. Försök igen om en stund.' },
  ),
)
