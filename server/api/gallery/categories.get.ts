import { db } from '../../db/client'
import { listGalleryCategories } from '../../utils/mediaCategories'
import { handlePublicRead } from '../../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'gallery.categories.get',
    () => listGalleryCategories(db),
    { errorMessage: 'Kunde inte hämta gallerikategorier just nu.' },
  ),
)
