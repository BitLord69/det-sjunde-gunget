import { db } from '../../../db/client'
import { getPublicGigMedia } from '../../../utils/gigMediaLinks'
import { ContentNotFoundError } from '../../../utils/media/contentTransactions'
import { handlePublicRead } from '../../../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'gigs.media.get',
    async () => {
      const id = getRouterParam(event, 'id')?.trim()
      if (!id) {
        throw createError({ statusCode: 400, statusMessage: 'Spelnings-ID saknas.' })
      }
      try {
        return await getPublicGigMedia(db, id)
      } catch (err) {
        if (err instanceof ContentNotFoundError) {
          throw createError({ statusCode: 404, statusMessage: err.message })
        }
        throw err
      }
    },
    { errorMessage: 'Kunde inte hämta bilder och videor för spelningen just nu.' },
  ),
)
