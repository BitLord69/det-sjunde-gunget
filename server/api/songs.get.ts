import { asc } from 'drizzle-orm'
import { db } from '../db/client'
import { songs } from '../db/schema'
import { handlePublicRead } from '../utils/publicApi'

export default defineEventHandler((event) =>
  handlePublicRead(
    event,
    'songs.get',
    () => db.select().from(songs).orderBy(asc(songs.sortOrder)),
    { errorMessage: 'Kunde inte hämta låtkatalogen just nu. Försök igen om en stund.' },
  ),
)
