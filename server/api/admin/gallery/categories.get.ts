import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import { listGalleryCategoriesWithCounts } from '../../../utils/mediaCategories'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')
  return await listGalleryCategoriesWithCounts(db)
})
