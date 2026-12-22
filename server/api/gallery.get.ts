import { desc, eq } from 'drizzle-orm'
import { db } from '../db/client'
import { galleryItems } from '../db/schema'
import { getLinkedGigsByGalleryItemMap } from '../utils/gigMediaLinks'
import { handlePublicRead } from '../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'gallery.get',
    async () => {
      const query = getQuery(event)
      const category = query.category as 'photo' | 'video' | 'fan_central' | undefined
      const epk = query.epk === 'true'
      const band = query.band === 'true'

      const fetchItems = async () => {
        if (band) {
          return await db
            .select()
            .from(galleryItems)
            .where(eq(galleryItems.showOnBandPage, true))
            .orderBy(desc(galleryItems.createdAt))
        }
        if (epk) {
          return await db
            .select()
            .from(galleryItems)
            .where(eq(galleryItems.isEpk, true))
            .orderBy(desc(galleryItems.createdAt))
        }
        if (category) {
          return await db
            .select()
            .from(galleryItems)
            .where(eq(galleryItems.category, category))
            .orderBy(desc(galleryItems.createdAt))
        }
        return await db
          .select()
          .from(galleryItems)
          .orderBy(desc(galleryItems.createdAt))
      }

      const items = await fetchItems()
      const linkedGigsMap = await getLinkedGigsByGalleryItemMap(
        db,
        items.map((item) => item.id),
      )

      return items.map((item) => ({
        ...item,
        linkedGigs: linkedGigsMap.get(item.id) ?? [],
      }))
    },
    { errorMessage: 'Kunde inte hämta galleriet just nu. Försök igen om en stund.' },
  ),
)
