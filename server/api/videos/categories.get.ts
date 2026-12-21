import { db } from '../../db/client'
import { listVideoCategories } from '../../utils/mediaCategories'
import { handlePublicRead } from '../../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'videos.categories.get',
    () => listVideoCategories(db),
    { errorMessage: 'Kunde inte hämta videokategorier just nu.' },
  ),
)
