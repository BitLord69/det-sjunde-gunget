import { asc, desc, eq } from 'drizzle-orm'
import { db } from '../../db/client'
import { epkDocuments } from '../../db/schema'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600')
  return await db
    .select()
    .from(epkDocuments)
    .where(eq(epkDocuments.isActive, true))
    .orderBy(asc(epkDocuments.sortOrder), desc(epkDocuments.createdAt))
})
